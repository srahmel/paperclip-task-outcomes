import {
  DEFINITION_KEY, REVIEW_KEY, type Approval, type Comment, type Context, type Details, type Issue, type IssueDocument,
  type Related, type Run, type RunRecord,
} from "./outcomes.ts";
import { eachLimited, type StreamSpec } from "./paging.ts";
import { pendingDecision } from "./close.ts";
import type { Decision } from "./blockers.ts";

type Named = { id: string; name: string };
type Agent = Named & { role: string; companyId: string; status: string };
export function coordinatorFor(company: string, agents: Agent[]) {
  const candidates = agents.filter(a => a.companyId === company && a.role === "ceo" && a.status !== "terminated");
  return candidates.length === 1 ? candidates[0] : undefined;
}
type Membership = { status:string; membershipRole:string; user?: { id: string; name: string | null; email: string } | null };
export type Meta = { projects: Named[]; agents: Agent[]; people: Named[]; companyOwners:string[] };

async function request<T>(path: string, signal: AbortSignal | undefined, init: RequestInit = {}): Promise<T> {
  const response = await fetch("/api" + path, { credentials: "same-origin", signal, cache: "no-store", ...init });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    const error = new Error("Paperclip request failed");
    Object.assign(error, { status: response.status });
    throw error;
  }
  return response.json() as Promise<T>;
}

export const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, signal);
const send = <T>(method: string, path: string, body: unknown) => request<T>(path, undefined, {
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

const companyPath = (company: string) => "/companies/" + encodeURIComponent(company);

export async function getMeta(company: string, signal: AbortSignal): Promise<Meta> {
  const base = companyPath(company);
  const [projects, agents, members] = await Promise.all([
    get<Named[]>(base + "/projects", signal),
    get<Agent[]>(base + "/agents", signal).catch(() => []),
    get<{ members: Membership[] }>(base + "/members", signal).catch(() => ({ members: [] })),
  ]);
  const people = members.members.flatMap(({ user }) => user ? [{ id: user.id, name: user.name || user.email }] : []);
  const companyOwners = members.members.flatMap(m => m.user && m.status === "active" && m.membershipRole === "owner" ? [m.user.id] : []);
  return { projects, agents, people, companyOwners };
}

/** One server page of issues, newest activity first. */
export async function fetchIssuePage(company: string, params: StreamSpec, offset: number, limit: number, signal: AbortSignal) {
  const query = new URLSearchParams({ ...params, limit: String(limit), offset: String(offset) });
  const batch = await get<Issue[]>(companyPath(company) + "/issues?" + query, signal);
  return batch.filter((issue) => issue.companyId === company);
}

async function listChildren(company: string, parentId: string, signal: AbortSignal) {
  const issues = new Map<string, Issue>();
  const limit = 100;
  let afterId: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: String(limit), sortField: "id", sortDir: "asc", parentId });
    if (afterId) query.set("afterId", afterId);
    const batch = await get<Issue[]>(companyPath(company) + "/issues?" + query, signal);
    for (const issue of batch) if (issue.companyId === company) issues.set(issue.id, issue);
    if (batch.length < limit) return [...issues.values()];
    const next = batch.at(-1)?.id;
    if (!next || next === afterId) throw new Error("Paperclip issue pagination did not advance");
    afterId = next;
  }
}

/**
 * Load full details for the issues of one page that carry an owner or coordinator review.
 * The batch route returns only issues readable under the current viewer's session.
 */
export async function checkRecordedDefinitions(company: string, issues: Issue[], signal: AbortSignal, onDetails: (details: Details) => void) {
  const candidates = issues.filter(i => i.status !== "cancelled" && (i.status === "done" || i.responsibleUserId || i.createdByUserId));
  const agents = await get<Agent[]>(companyPath(company) + "/agents", signal).catch(() => []);
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const ids = candidates.slice(offset, offset + 100).map(i => i.id);
    const recorded = new Set<string>();
    for (const key of [DEFINITION_KEY, REVIEW_KEY]) {
      const query = new URLSearchParams({ key, issueIds: ids.join(","), includeBody: "false" });
      const { items } = await get<{ items: { issueId: string; document: object | null }[] }>(
        companyPath(company) + "/issue-documents?" + query, signal,
      );
      for (const row of items) if (row.document && ids.includes(row.issueId)) recorded.add(row.issueId);
    }
    await eachLimited([...recorded], 4, async (id) => {
      const detail = await getDetails(company, id, signal, false, agents).catch(() => undefined);
      if (detail && !signal.aborted) onDetails(detail);
    }, signal);
  }
}

export async function getDetails(company: string, id: string, signal: AbortSignal, includeComments = true, agents?: Agent[]): Promise<Details> {
  const base = "/issues/" + encodeURIComponent(id);
  const issue = await get<Issue>(base, signal);
  if (issue.companyId !== company) throw new Error("Issue outside active company.");
  const [children, approvals, documents, comments, runs, context, decisions] = await Promise.all([
    listChildren(company, issue.id, signal),
    get<Approval[]>(base + "/approvals", signal),
    get<IssueDocument[]>(base + "/documents", signal),
    includeComments ? get<Comment[]>(base + "/comments", signal) : Promise.resolve([]),
    get<Run[]>(base + "/live-runs", signal),
    issueContext(company, issue, signal),
    get<Decision[]>(base + "/interactions", signal),
  ]);
  return { issue, children, approvals, document: documents.find((doc) => doc.key === DEFINITION_KEY) ?? null, comments, runs, context,
    reviewDocument: documents.find(doc => doc.key === REVIEW_KEY),
    coordinator: coordinatorFor(company, agents ?? await get<Agent[]>(companyPath(company) + "/agents", signal).catch(() => [])),
    pendingDecision: pendingDecision(decisions) };
}

const historyLength = 5;
const needsHistory = (issue: Issue) => Boolean(issue.assigneeAgentId) && !["done", "cancelled", "backlog"].includes(issue.status);

/** The latest runs of an agent-assigned open issue, newest first. Unreadable history counts as none. */
async function runHistory(issue: Issue, signal: AbortSignal): Promise<RunRecord[]> {
  if (!needsHistory(issue)) return [];
  const runs = await get<RunRecord[]>("/issues/" + encodeURIComponent(issue.id) + "/runs", signal).catch(() => []);
  return Array.isArray(runs) ? runs.slice(0, historyLength) : [];
}

/** The terminal blocker's own record when the issue's direct dependencies do not name its assignment. */
async function blockerRecord(company: string, issue: Issue, signal: AbortSignal): Promise<Related | null> {
  const terminal = issue.blockerAttention?.terminalBlocker;
  if (!terminal || issue.blockedBy?.some(({ id }) => id === terminal.id)) return null;
  return readRelated(company, terminal.id, signal);
}

async function readRelated(company: string, issueId: string, signal: AbortSignal): Promise<Related | null> {
  const record = await get<Issue>("/issues/" + encodeURIComponent(issueId), signal).catch(() => null);
  if (!record || record.companyId !== company) return null;
  const { id, identifier, title, status, assigneeAgentId, assigneeUserId } = record;
  return { id, identifier, title, status, assigneeAgentId, assigneeUserId };
}

async function issueContext(company: string, issue: Issue, signal: AbortSignal): Promise<Context> {
  const [history, blocker] = await Promise.all([runHistory(issue, signal), blockerRecord(company, issue, signal)]);
  return { history, blockers: new Map(blocker ? [[blocker.id, blocker]] : []) };
}

/** Context for the rows of one overview page, read with the viewer's session and bounded concurrency. */
export async function pageContexts(company: string, issues: Issue[], signal: AbortSignal, onContext: (id: string, context: Context) => void) {
  const blockers = new Map<string, Promise<Related | null>>();
  await eachLimited(issues.filter((issue) => needsHistory(issue) || issue.blockerAttention?.terminalBlocker), 4, async (issue) => {
    const terminal = issue.blockerAttention?.terminalBlocker;
    const listed = terminal && issue.blockedBy?.some(({ id }) => id === terminal.id);
    if (terminal && !listed && !blockers.has(terminal.id)) blockers.set(terminal.id, readRelated(company, terminal.id, signal));
    const [history, blocker] = await Promise.all([
      runHistory(issue, signal), terminal && !listed ? blockers.get(terminal.id)! : Promise.resolve(null),
    ]);
    if (!signal.aborted) onContext(issue.id, { history, blockers: new Map(blocker ? [[blocker.id, blocker]] : []) });
  }, signal);
}

export function updateIssue(id: string, body: { status?: string; comment?: string }) {
  return send<Issue>("PATCH", "/issues/" + encodeURIComponent(id), {
    ...body, ...(body.comment ? { commentClientRequestId: crypto.randomUUID() } : {}),
  });
}

export function addComment(id: string, body: string) {
  return send<Comment>("POST", "/issues/" + encodeURIComponent(id) + "/comments", { body, clientRequestId: crypto.randomUUID() });
}

export function saveDefinition(id: string, body: string, baseRevisionId: string | null) {
  return send<IssueDocument>("PUT", "/issues/" + encodeURIComponent(id) + "/documents/" + DEFINITION_KEY, {
    title: "Definition of Done", format: "markdown", body, baseRevisionId, changeSummary: "Completion confirmed in Task Outcomes",
  });
}
