import { DEFINITION_KEY, type IssueDocument, type Comment, type Run, type RunRecord } from "./outcomes.ts";
import { completionChecks, review, visible, type Work, type RecordSet, type Report } from "./blockers.ts";
import { eachLimited } from "./paging.ts";
import { pendingDecision, reviewHeld } from "./close.ts";

export type Read = <T>(path: string) => Promise<T>;
type Project = { id: string; visibility: string };
type Documents = { items: { issueId: string; document: IssueDocument | null }[] };
type Options = {
  now?: number; signal?: AbortSignal; projectId?: string; includeCompletions?: boolean;
  exclude?: (issue: Work) => boolean;
  onProgress?: (checked: number, total: number) => void;
};

// Use the caller's own API session. There is no company-wide cache of issue text or decisions.
export async function scan(company: string, read: Read, options: Options = {}): Promise<Report> {
  const { now = Date.now(), signal, projectId } = options;
  const base = "/companies/" + encodeURIComponent(company);
  const projects = new Set((await read<Project[]>(base + "/projects")).filter(p => p.visibility === "open").map(p => p.id));
  const rows = new Map<string, Work>();
  const docs = new Map<string, IssueDocument>();
  let partial = false;
  let skipped = 0;
  async function collect(status: string) {
    const query = new URLSearchParams({ status, limit: "100", sortField: "id", sortDir: "asc", excludeRoutineExecutions: "true" });
    if (status === "done") {
      // The coordinator also checks recent completions without a structured definition.
      query.set("view", "index");
      query.set("updatedSince", new Date(now - 7 * 86400000).toISOString());
    }
    if (projectId) query.set("projectId", projectId);
    for (let page = 0; page < 50; page++) {
      signal?.throwIfAborted();
      const list = await read<Work[]>(base + "/issues?" + query);
      const allowed = list.filter(i => visible(i, company, projects) && !options.exclude?.(i) && (!projectId || i.projectId === projectId)
        && status.split(",").includes(i.status));
      const ids = allowed.map(i => i.id);
      if (ids.length) {
        const params = new URLSearchParams({ key: DEFINITION_KEY, issueIds: ids.join(","), includeBody: "true" });
        try {
          const batch = await read<Documents>(base + "/issue-documents?" + params);
          for (const {issueId, document} of batch.items) {
            if (document && ids.includes(issueId) && document.issueId === issueId) docs.set(issueId, document);
          }
        } catch { signal?.throwIfAborted(); partial = true; }
      }
      for (const i of allowed) if (i.status !== "done" || docs.has(i.id) ||
        (options.includeCompletions && i.assigneeAgentId && Date.parse(i.completedAt ?? "") >= now - 7 * 86400000)) rows.set(i.id, i);
      if (list.length < 100) return;
      const cursor = list.at(-1)?.id;
      if (!cursor || cursor === query.get("afterId")) break;
      query.set("afterId", cursor);
    }
    partial = true;
  }
  await Promise.all([collect("blocked,todo,in_review,in_progress"), collect("done")]);
  const records: RecordSet[] = [];
  await eachLimited([...rows.values()], 4, async listed => {
    const path = "/issues/" + encodeURIComponent(listed.id);
    try {
      const doc = docs.get(listed.id) ?? null;
      const load = (listed.descriptionTruncated && (listed.assigneeUserId || options.exclude)) || listed.status === "blocked" || doc ||
        (options.includeCompletions && ["done","in_review","in_progress"].includes(listed.status));
      const issue = load ? await read<Work>(path) : { ...listed };
      if (options.exclude?.(issue)) return;
      if (issue.id !== listed.id || !visible(issue, company, projects) || issue.status !== listed.status ||
          (projectId && issue.projectId !== projectId)) { skipped++; return; }
      // The detail endpoint omits activity from comments and document edits included in the list.
      if (listed.lastActivityAt && Date.parse(listed.lastActivityAt) > Date.parse(issue.lastActivityAt ?? issue.updatedAt)) {
        issue.lastActivityAt = listed.lastActivityAt;
      }
      if (listed.activeRun && !issue.activeRun) issue.activeRun = listed.activeRun;
      const record: RecordSet = { issue, document: doc, comments: [], approvals: [], decisions: [] };
      if (issue.status !== "done" && issue.assigneeAgentId) {
        // Run history is advisory. An unreadable history only omits the repeated-failure check.
        const history = await read<RunRecord[]>(path + "/runs").catch(() => []);
        issue.recentRuns = Array.isArray(history) ? history.slice(0, 5) : [];
      }
      if (issue.status !== "done" && !issue.activeRun && !issue.executionRunId) {
        const [approvals, decisions, notes, runs] = await Promise.all([
          read<RecordSet["approvals"]>(path + "/approvals"), read<RecordSet["decisions"]>(path + "/interactions"),
          read<Comment[]>(path + "/comments?order=desc&limit=5"), read<Run[]>(path + "/live-runs"),
        ]);
        if (![approvals, decisions, notes, runs].every(Array.isArray)) throw new Error("Missing task details");
        record.comments = notes;
        record.approvals = approvals;
        record.decisions = decisions;
        issue.activeRun = runs.find(r => ["queued", "running"].includes(r.status)) ?? null;
      }
      records.push(record);
    } catch { signal?.throwIfAborted(); skipped++; }
    finally { options.onProgress?.(records.length + skipped, rows.size); }
  }, signal);
  signal?.throwIfAborted();
  return { cases: review(records, now), checked: records.length, skipped, partial: partial || skipped > 0,
    ...(options.includeCompletions ? { completions: completionChecks(records, now),
      openReviews: records.filter(({issue,decisions,approvals}) =>
        ["in_review","in_progress"].includes(issue.status) && !!issue.assigneeAgentId && !issue.assigneeUserId &&
        !issue.activeRun && !issue.executionRunId && !issue.scheduledRetry && !issue.monitorNextCheckAt &&
        !issue.executionBlocker && !issue.blockerAttention?.unresolvedBlockerCount && !reviewHeld(issue) &&
        !pendingDecision(decisions) && approvals.every(a => ["approved","cancelled"].includes(a.status)))
        .map(row => row.issue).sort((a,b) => a.updatedAt.localeCompare(b.updatedAt)),
    } : {}) };
}
