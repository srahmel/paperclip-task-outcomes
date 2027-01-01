export const DEFINITION_KEY = "definition-of-done";

export const REVIEW_KEY = "coordinator-review";
export type Outcome = "accepted" | "rework" | "evidence" | "open" | "verification" | "unverified" | "verified" | "failed" | "cancelled";

export type Assignment = {
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
};

export type Related = Assignment & { id: string; identifier: string; title: string; status: string };

export type Issue = Related & {
  executionState?: { status?: string; currentParticipant?: { type: string; agentId?: string; userId?: string } };
  executionPolicy?: { stages: unknown[] }; scheduledRetry?: unknown; executionBlocker?: unknown;
  executionRunId?: string | null;
  companyId: string;
  projectId: string | null;
  project?: { name: string } | null;
  parentId: string | null;
  description: string | null;
  createdByUserId?: string | null;
  responsibleUserId?: string | null;
  completedAt?: string | null;
  createdAt?: string;
  updatedAt: string;
  lastActivityAt?: string;
  blockedBy?: Related[];
  blockerAttention?: { unresolvedBlockerCount?: number; terminalBlocker?: Related | null };
  activeRun?: { id: string; status: string } | null;
};

export type IssueDocument = {
  key: string;
  issueId: string;
  body: string;
  updatedByUserId: string | null;
  updatedByAgentId: string | null;
  updatedAt: string;
  latestRevisionId?: string | null;
};

export type Approval = { id: string; status: string };
export type Comment = { id: string; body: string; createdAt: string; deletedAt?: string | null };
export type Run = { id: string; status: string; agentId?: string | null };
/** A run from the issue's run history, newest first. */
export type RunRecord = { runId?: string; status: string; errorCode?: string | null; startedAt?: string | null;
  contextIssueId?: string | null; retryOfRunId?: string | null; createdAt?: string; invocationSource?: string };

// The feed also includes runs on other tasks that only mentioned this one.
export function taskHistory(id: string, runs: RunRecord[]) {
  return Array.isArray(runs) ? runs.filter(x => x.contextIssueId === undefined || x.contextIssueId === id).slice(0, 5) : [];
}
export type Criterion = { title: string; result: "passed" | "pending" | "failed"; evidence: string };
export type Definition = { criteria: Criterion[]; document: IssueDocument };
export type Details = {
  coordinator?: { id: string; name: string };
  reviewDocument?: IssueDocument;
  pendingDecision?: boolean;
  issue: Issue;
  children: Related[];
  approvals: Approval[];
  document: IssueDocument | null;
  comments: Comment[];
  runs: Run[];
  context?: Context;
};

type Action = "noAction" | "dependency" | "child" | "approval" | "approvalFollowUp" |
  "running" | "queued" | "resolveBlocker" | "correctDelivery" | "checkDelivery" | "collectEvidence" |
  "continueWork" | "assignOwner" | "checkRuns";
export type NextStep = { key: Action; related?: Related; owner?: Assignment; approval?: Approval };

/** Facts read outside the issue record: resolved blocker assignments and the issue's run history. */
export type Context = { blockers?: ReadonlyMap<string, Related>; history?: RunRecord[] };

const unsuccessful = ["failed", "timed_out"];

/**
 * Consecutive finished runs without success, newest first, ignoring a run still queued or running.
 * A configuration failure counts as stuck on its own, because a retry repeats it.
 */
export function stuckRuns(history: RunRecord[] | undefined) {
  const finished = (history ?? []).filter(({ status }) => !["queued", "running"].includes(status));
  let count = 0;
  for (const run of finished) {
    if (!unsuccessful.includes(run.status)) break;
    count++;
  }
  const configuration = finished[0]?.errorCode === "configuration_incomplete";
  return { count, errorCode: count ? finished[0].errorCode ?? null : null, stuck: count >= 2 || (count >= 1 && configuration) };
}

/** The blocking issue with its assignment, which the terminal-blocker summary omits. */
function withAssignment(blocker: Related | { id: string; identifier: string; title: string } | undefined, issue: Issue, context?: Context) {
  if (!blocker) return undefined;
  const listed = issue.blockedBy?.find(({ id }) => id === blocker.id);
  return { status: "", ...blocker, ...context?.blockers?.get(blocker.id), ...listed } as Related;
}

export function readDefinition(issue: Issue, document: IssueDocument | null): Definition | null {
  if (!document || document.issueId !== issue.id || document.key !== DEFINITION_KEY) return null;
  const author = document.updatedByUserId;
  if (!author || document.updatedByAgentId) return null;
  if (author !== (issue.responsibleUserId || issue.createdByUserId)) return null;
  try {
    const json = document.body.trim().replace(/^```json\s*\r?\n([\s\S]*)\r?\n```$/i, "$1");
    const entry = JSON.parse(json);
    if (entry.version !== 1 || entry.title !== issue.title || entry.scope !== (issue.description ?? "")) return null;
    if (!Array.isArray(entry.criteria) || !entry.criteria.length || entry.criteria.length > 50) return null;
    const criteria: Criterion[] = entry.criteria.map((criterion: Criterion) => {
      if (!criterion || typeof criterion.title !== "string" || !criterion.title.trim() ||
          !["passed", "pending", "failed"].includes(criterion.result) ||
          typeof criterion.evidence !== "string" ||
          (criterion.result !== "pending" && !criterion.evidence.trim())) {
        throw new Error("Invalid criterion");
      }
      return { title: criterion.title, result: criterion.result, evidence: criterion.evidence };
    });
    if (new Set(criteria.map(({ title }) => title.trim())).size !== criteria.length) return null;
    return { criteria, document };
  } catch {
    return null;
  }
}

export function readReview(issue: Issue, doc?: IssueDocument, coordinator?: Details["coordinator"], truncatedIndex = false) {
  if (!doc || !coordinator?.id || doc.issueId !== issue.id || doc.key !== REVIEW_KEY ||
      doc.updatedByAgentId !== coordinator.id || doc.updatedByUserId || issue.status !== "done" ||
      !issue.completedAt || !(Date.parse(doc.updatedAt) >= Date.parse(issue.completedAt))) return null;
  try {
    const raw = doc.body.trim().replace(/^```json\s*([\s\S]*)\s*```$/i, "$1");
    // Paperclip may expand escaped line breaks inside JSON string values.
    const data = JSON.parse(raw.replace(/"(?:[^"\\]|\\[\s\S])*"/g, value =>
      value.replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t")));
    if (data.version !== 1 || data.title !== issue.title || typeof data.scope !== "string" ||
        (truncatedIndex ? !issue.description || !data.scope.startsWith(issue.description) : data.scope !== (issue.description ?? "")) ||
        data.completedAt !== issue.completedAt || typeof data.reason !== "string" || !data.reason.trim() ||
        !["accepted", "rework", "evidence"].includes(data.decision)) return null;
    return { decision: data.decision as "accepted" | "rework" | "evidence", reason: String(data.reason).trim(),
      coordinator, updatedAt: doc.updatedAt };
  } catch { return null; }
}

function isClosed(issue: Related): boolean {
  return ["done", "cancelled"].includes(issue.status);
}

export function assess(issue: Issue, details?: Details, given?: Context) {
  const context = given ?? details?.context;
  const definition = readDefinition(issue, details?.document ?? null);
  const requiredApprovals = details?.approvals ?? [];
  const pendingApproval = requiredApprovals.find(({ status }) => status === "pending") ??
    requiredApprovals.find(({ status }) => status !== "approved" && status !== "cancelled");
  const blocker = withAssignment(issue.blockerAttention?.terminalBlocker ?? issue.blockedBy?.find((item) => !isClosed(item)), issue, context);
  const runs = stuckRuns(context?.history);
  const child = details?.children.find((item) => !isClosed(item));
  const activeRun = details?.runs.find(({ status }) => ["queued", "running"].includes(status)) ?? issue.activeRun;
  const blocked = Boolean(blocker || child || issue.blockerAttention?.unresolvedBlockerCount || issue.status === "blocked");
  const review = readReview(issue, details?.reviewDocument, details?.coordinator);
  const canVerify = Boolean(details && !blocked && !pendingApproval && !activeRun && !details.pendingDecision &&
    !issue.executionRunId && !issue.scheduledRetry && !issue.executionBlocker && !issue.executionState?.currentParticipant &&
    (!issue.executionPolicy?.stages?.length || issue.executionState?.status === "approved") &&
    (!issue.executionState?.status || ["idle", "completed", "approved"].includes(issue.executionState.status)));
  let outcome: Outcome = "open";
  if (issue.status === "cancelled") outcome = "cancelled";
  else if (definition?.criteria.some(({ result }) => result === "failed")) outcome = "failed";
  else if (canVerify && definition?.criteria.every(({ result }) => result === "passed") && issue.status === "done") outcome = "verified";
  else if (issue.status === "in_review" || definition?.criteria.some(({ result }) => result === "pending")) outcome = "verification";
  else if (review && !details?.document && (review.decision !== "accepted" || canVerify)) outcome = review.decision;
  else if (issue.status === "done") outcome = review ? "verification" : "unverified";

  let next: NextStep;
  if (outcome === "cancelled" || outcome === "verified" || outcome === "accepted") next = { key: "noAction" };
  else if (blocker && !isClosed(blocker)) next = { key: "dependency", related: blocker, owner: blocker };
  else if (child) next = { key: "child", related: child, owner: child };
  else if (pendingApproval?.status === "pending") next = { key: "approval", approval: pendingApproval };
  else if (pendingApproval) next = { key: "approvalFollowUp", approval: pendingApproval, owner: issue };
  else if (runs.stuck && !isClosed(issue)) next = { key: "checkRuns", owner: issue };
  else if (activeRun) next = { key: activeRun.status === "queued" ? "queued" : "running", owner: issue };
  else if (blocked) next = { key: "resolveBlocker", owner: issue };
  else if (outcome === "evidence") next = { key: "collectEvidence", owner: { assigneeAgentId: review!.coordinator.id } };
  else if (outcome === "rework") next = { key: "correctDelivery", owner: issue };
  else if (outcome === "failed") next = { key: "correctDelivery", owner: issue };
  else if (outcome === "verification") next = { key: "checkDelivery", owner: issue };
  else if (outcome === "unverified") next = {
    key: "collectEvidence",
    owner: details?.coordinator ? { assigneeAgentId: details.coordinator.id } : issue.responsibleUserId || issue.createdByUserId
      ? { assigneeUserId: issue.responsibleUserId || issue.createdByUserId }
      : issue,
  };
  else if (issue.assigneeAgentId || issue.assigneeUserId) next = { key: "continueWork", owner: issue };
  else next = { key: "assignOwner" };
  return { outcome, next, definition, runs, review };
}

export type Source = { id: string; label: string; text: string; path: string };

export function suggestionSources(details: Details): Source[] {
  const { issue } = details;
  const path = "/issues/" + encodeURIComponent(issue.identifier || issue.id);
  const sources: Source[] = [{
    id: "request",
    label: issue.identifier || issue.title,
    text: [issue.title, "Status: " + issue.status, issue.description ?? ""].join("\n").slice(0, 4200),
    path,
  }];
  const related = [issue.blockerAttention?.terminalBlocker, ...(issue.blockedBy ?? []), ...details.children]
    .filter((item): item is Related => Boolean(item));
  const unique = [...new Map(related.map((item) => [item.id, item])).values()];
  unique.slice(0, 5).forEach((item, index) => sources.push({
    id: "dependency-" + (index + 1), label: item.identifier,
    text: [item.identifier, item.title, item.status].join(" · ").slice(0, 360),
    path: "/issues/" + encodeURIComponent(item.identifier || item.id),
  }));
  details.approvals.slice(0, 3).forEach((approval, index) => sources.push({
    id: "approval-" + (index + 1), label: "Approval " + (index + 1), text: approval.status,
    path: "/approvals/" + encodeURIComponent(approval.id),
  }));
  if (details.document) sources.push({
    id: "criteria", label: "Definition of Done", text: details.document.body.slice(0, 1600), path: path + "#document-" + DEFINITION_KEY,
  });
  [...details.comments].filter(({ deletedAt }) => !deletedAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 5)
    .forEach((comment, index) => sources.push({
      id: "comment-" + (index + 1), label: "Comment " + (index + 1),
      text: comment.body.slice(0, 900), path: path + "#comment-" + encodeURIComponent(comment.id),
    }));
  return sources;
}

/** The user whose confirmation counts for the Definition of Done. */
export function taskOwner(issue: Issue) {
  return issue.responsibleUserId || issue.createdByUserId || null;
}

/**
 * Build the Definition of Done body for a completion confirmed by the task owner.
 * Pending criteria take the confirmation as evidence; a failed criterion blocks confirmation.
 */
export function confirmedDefinition(issue: Issue, current: Definition | null, evidence: string, title: string): string {
  const note = evidence.trim();
  if (!note) throw new Error("Evidence required");
  if (current?.criteria.some(({ result }) => result === "failed")) throw new Error("A failed criterion needs corrective work");
  const criteria: Criterion[] = current
    ? current.criteria.map((criterion) => criterion.result === "pending" ? { ...criterion, result: "passed", evidence: note } : criterion)
    : [{ title, result: "passed", evidence: note }];
  const body = { version: 1, title: issue.title, scope: issue.description ?? "", criteria };
  return "```json\n" + JSON.stringify(body, null, 2) + "\n```";
}

/** The version of an issue a cached suggestion was made for. */
export function activityBasis(issue: Pick<Issue, "lastActivityAt" | "updatedAt">) {
  return issue.lastActivityAt ?? issue.updatedAt;
}
