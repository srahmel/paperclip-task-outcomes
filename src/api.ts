import { DEFINITION_KEY, type Approval, type Comment, type Details, type Issue, type IssueDocument, type Run } from "./outcomes.ts";

type Named = { id: string; name: string };
type Membership = { user?: { id: string; name: string | null; email: string } | null };
export type Board = { issues: Issue[]; projects: Named[]; agents: Named[]; people: Named[]; verifiedSources: Record<string, Details> };

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch("/api" + path, { credentials: "same-origin", signal, cache: "no-store" });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    const error = new Error("Paperclip request failed");
    Object.assign(error, { status: response.status });
    throw error;
  }
  return response.json() as Promise<T>;
}

async function listIssues(company: string, signal: AbortSignal, extra: Record<string, string> = {}) {
  const issues = new Map<string, Issue>();
  const limit = 100;
  let afterId: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: String(limit), sortField: "id", sortDir: "asc", ...extra });
    if (afterId) query.set("afterId", afterId);
    const batch = await get<Issue[]>("/companies/" + encodeURIComponent(company) + "/issues?" + query, signal);
    for (const issue of batch) if (issue.companyId === company) issues.set(issue.id, issue);
    if (batch.length < limit) return [...issues.values()];
    const next = batch.at(-1)?.id;
    if (!next || next === afterId) throw new Error("Paperclip issue pagination did not advance");
    afterId = next;
  }
}

export async function getBoard(company: string, signal: AbortSignal): Promise<Board> {
  const base = "/companies/" + encodeURIComponent(company);
  const [issues, projects, agents, members] = await Promise.all([
    listIssues(company, signal),
    get<Named[]>(base + "/projects", signal),
    get<Named[]>(base + "/agents", signal).catch(() => []),
    get<{ members: Membership[] }>(base + "/members", signal).catch(() => ({ members: [] })),
  ]);
  const people = members.members.flatMap(({ user }) =>
    user ? [{ id: user.id, name: user.name || user.email }] : [],
  );
  const verifiedSources = await checkRecordedDefinitions(company, issues, signal);
  return { issues, projects, agents, people, verifiedSources };
}

// The batch route returns only issues readable under the current viewer's session.
async function checkRecordedDefinitions(company: string, issues: Issue[], signal: AbortSignal) {
  const results: Record<string, Details> = {};
  const candidates = issues.filter((issue) => (issue.responsibleUserId || issue.createdByUserId) && issue.status !== "cancelled");
  for (let offset = 0; offset < candidates.length; offset += 100) {
    const query = new URLSearchParams({
      key: DEFINITION_KEY,
      issueIds: candidates.slice(offset, offset + 100).map(({ id }) => id).join(","),
      includeBody: "false",
    });
    try {
      const { items } = await get<{ items: { issueId: string; document: object | null }[] }>(
        "/companies/" + encodeURIComponent(company) + "/issue-documents?" + query, signal,
      );
      for (const { issueId, document } of items) {
        if (!document) continue;
        const detail = await getDetails(company, issueId, signal, false).catch(() => undefined);
        if (detail) results[issueId] = detail;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      break;
    }
  }
  return results;
}

export async function getDetails(company: string, id: string, signal: AbortSignal, includeComments = true): Promise<Details> {
  const base = "/issues/" + encodeURIComponent(id);
  const issue = await get<Issue>(base, signal);
  if (issue.companyId !== company) throw new Error("Issue outside active company.");
  const [children, approvals, documents, comments, runs] = await Promise.all([
    listIssues(company, signal, { parentId: issue.id }),
    get<Approval[]>(base + "/approvals", signal),
    get<IssueDocument[]>(base + "/documents", signal),
    includeComments ? get<Comment[]>(base + "/comments", signal) : Promise.resolve([]),
    get<Run[]>(base + "/live-runs", signal),
  ]);
  return { issue, children, approvals, document: documents.find((doc) => doc.key === DEFINITION_KEY) ?? null, comments, runs };
}
