import { DEFINITION_KEY, type Approval, type Comment, type Details, type Issue, type IssueDocument, type Run } from "./outcomes.ts";
import { eachLimited, type StreamSpec } from "./paging.ts";

type Named = { id: string; name: string };
type Membership = { user?: { id: string; name: string | null; email: string } | null };
export type Meta = { projects: Named[]; agents: Named[]; people: Named[] };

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
    get<Named[]>(base + "/agents", signal).catch(() => []),
    get<{ members: Membership[] }>(base + "/members", signal).catch(() => ({ members: [] })),
  ]);
  const people = members.members.flatMap(({ user }) => user ? [{ id: user.id, name: user.name || user.email }] : []);
  return { projects, agents, people };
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
 * Load full details for the issues of one page that carry a Definition of Done.
 * The batch route returns only issues readable under the current viewer's session.
 */
export async function checkRecordedDefinitions(company: string, issues: Issue[], signal: AbortSignal, onDetails: (details: Details) => void) {
  const candidates = issues.filter((issue) => (issue.responsibleUserId || issue.createdByUserId) && issue.status !== "cancelled");
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const query = new URLSearchParams({
      key: DEFINITION_KEY,
      issueIds: candidates.slice(offset, offset + 100).map(({ id }) => id).join(","),
      includeBody: "false",
    });
    const { items } = await get<{ items: { issueId: string; document: object | null }[] }>(
      companyPath(company) + "/issue-documents?" + query, signal,
    );
    const withDocument = items.filter(({ document }) => document).map(({ issueId }) => issueId);
    await eachLimited(withDocument, 4, async (issueId) => {
      const detail = await getDetails(company, issueId, signal, false).catch(() => undefined);
      if (detail && !signal.aborted) onDetails(detail);
    }, signal);
  }
}

export async function getDetails(company: string, id: string, signal: AbortSignal, includeComments = true): Promise<Details> {
  const base = "/issues/" + encodeURIComponent(id);
  const issue = await get<Issue>(base, signal);
  if (issue.companyId !== company) throw new Error("Issue outside active company.");
  const [children, approvals, documents, comments, runs] = await Promise.all([
    listChildren(company, issue.id, signal),
    get<Approval[]>(base + "/approvals", signal),
    get<IssueDocument[]>(base + "/documents", signal),
    includeComments ? get<Comment[]>(base + "/comments", signal) : Promise.resolve([]),
    get<Run[]>(base + "/live-runs", signal),
  ]);
  return { issue, children, approvals, document: documents.find((doc) => doc.key === DEFINITION_KEY) ?? null, comments, runs };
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
