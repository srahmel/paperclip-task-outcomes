import { activityBasis, readDefinition, stuckRuns, type Approval, type Comment, type Issue, type IssueDocument, type RunRecord } from "./outcomes.ts";

export type Work = Issue & {
  visibility: string; scope: string; priority?: string; originKind?: string;
  hiddenAt?: string | null; privacyRootIssueId?: string | null; privacyParentIssueId?: string | null;
  executionRunId?: string | null; monitorNextCheckAt?: string | null;
  descriptionTruncated?: boolean; completedAt?: string | null; projectWorkspaceId?: string | null;
  /** The latest runs, newest first. Read only for agent-assigned open work. */
  recentRuns?: (RunRecord & { agentId?: string; finishedAt?: string | null; scheduledRetryAt?: string | null })[];
  unblockDescriptor?: { owner: "board" | { agentId?: string; userId?: string } } | null;
  activeRecoveryAction?: { status: string; kind: string; cause?: string; ownerType?: string } | null;
  blockerAttention?: Issue["blockerAttention"] & {
    state?: string; terminalBlockerIssueId?: string | null; directBlockerIssueId?: string | null;
  };
};
export type Decision = {
  title?:string | null; payload?: {prompt?:string;questions?:{prompt?:string}[]};
  kind?: string; addresseeUserId?: string | null; resolverPolicy?: string;
  status: string; addresseeAgentId?: string | null; resolvedAt?: string | null;
  dismissedAt?: string | null; createdAt?: string; effectiveResolverPolicy?: string;
};
export type RecordSet = {
  pausedAssignee?: boolean;
  issue: Work; comments: (Comment & { authorAgentId?: string | null; createdByRunId?: string | null })[]; approvals: (Approval & { updatedAt?: string })[];
  decisions: Decision[]; document: IssueDocument | null;
};
export type Reason = "handoff" | "access" | "answered" | "evidence" | "scope" | "failed" | "stale" | "unowned" | "stopped" | "definition" |
  "waiting" | "stuck" | "internal" | "review" | "unfinished" | "workspace" | "unchanged" |
  "paused" | "recipient" | "retryWait" | "humanReview" | "unblockStart" | "localCheck";
export type Finding = { reason: Reason; source: Work; commentId?: string };
export type ReviewCase = { root: Work; findings: Finding[]; priority: number; pending: number; since: string };
export type Completion = {
  failedRevision?: string;
  issue: Work; completedAt: string; criteria: "missing" | "invalid" | "pending" | "failed" | "recordedPass";
};
export type Report = { cases: ReviewCase[]; skipped: number; checked: number; partial: boolean; completions?: Completion[];
  openReviews?: Work[]; stoppedChildren?: Work[] };

export function visible(i: Work, company: string, projects: Set<string>) {
  // Open handoffs retain a privacy parent too. Only a privacy root or private visibility denotes inherited privacy.
  return i.companyId === company && i.visibility === "open" && !i.privacyRootIssueId &&
    !i.hiddenAt && (i.scope === "agent" || i.scope === "board") && i.originKind !== "routine_execution" &&
    (!i.projectId || projects.has(i.projectId));
}

const active = (i: Work) => Boolean(i.executionRunId || (i.activeRun && ["queued", "running"].includes(i.activeRun.status)) ||
  i.recentRuns?.some(r => ["queued", "running"].includes(r.status)));
const scheduled = (i: Work, now: number) => Date.parse(i.monitorNextCheckAt ?? "") > now;
const strength: Record<Reason, number> = {
  paused: 99, recipient: 99, retryWait: 100, humanReview: 95, unblockStart: 100, localCheck:101,
  workspace: 99, unchanged: 98,
  failed: 100, review: 99, unfinished: 98, stuck: 97, internal: 96, waiting: 95, scope: 90, answered: 85, evidence: 80, access: 75, handoff: 70,
  definition: 60, unowned: 55, stopped: 50, stale: 45,
};
const day = 86_400_000;

// Compare at the same time of day after the given weekdays. A weekend does not consume the wait.
export function overdue(i: Work, now: number, weekdays = 2) {
  const followUp = Date.parse(i.monitorNextCheckAt ?? "");
  if (Number.isFinite(followUp)) return followUp <= now;
  return weekdaysElapsed(activityBasis(i), now, weekdays);
}

function weekdaysElapsed(start: string, now: number, weekdays: number) {
  let due = Date.parse(start);
  if (!Number.isFinite(due)) return false;
  for (let days = 0; days < weekdays;) {
    due += day;
    if (![0, 6].includes(new Date(due).getUTCDay())) days++;
  }
  return due <= now;
}

function waiting(r: RecordSet) {
  return r.approvals.some(a => ["pending", "revision_requested", "rejected"].includes(a.status)) ||
    r.decisions.some(d => d.status === "pending" && !d.dismissedAt);
}

// Require two consecutive, explicitly linked retries after a review gate stopped
// dispatch. Successful agent exits alone do not prove a loop or an answer.
function repeatedWait(r: RecordSet) {
  const i = r.issue;
  if (i.status !== "in_progress" || !i.assigneeAgentId || i.assigneeUserId ||
      !r.decisions.some(d => d.status === "pending" && d.dismissedAt)) return false;
  const runs = i.recentRuns?.slice(0, 4) ?? [];
  return runs.length === 4 && runs.every(x => x.contextIssueId === i.id &&
    x.agentId === i.assigneeAgentId && x.runId) && new Set(runs.map(x => x.runId)).size === 4 &&
    [0, 2].every(n => {
      const retry = runs[n], gate = runs[n + 1];
      return retry.status === "succeeded" && retry.retryOfRunId === gate.runId &&
        gate.status === "cancelled" && gate.startedAt === null &&
        gate.errorCode === "issue_continuation_waiting_on_review";
    });
}

function missedUnblock(i: Work) {
  const owner = i.unblockDescriptor?.owner;
  const run = i.recentRuns?.[0];
  return i.status === "blocked" && owner && owner !== "board" && owner.agentId &&
    owner.agentId !== i.assigneeAgentId && run?.agentId === owner.agentId && run.contextIssueId === i.id &&
    run.status === "cancelled" && run.startedAt === null && run.invocationSource === "automation" &&
    run.errorCode === "issue_assignee_changed" && Date.parse(run.createdAt ?? "") >= Date.parse(i.updatedAt);
}

function humanReview(i: Work) {
  return i.executionState?.status === "pending" && i.executionState.currentParticipant?.type === "user";
}

// Inspect delivery of an internal question without resolving it or reviving the waiting owner.
function overdueQuestion(r: RecordSet, now: number) {
  const pending = r.decisions.filter(d => d.status === "pending" && !d.dismissedAt);
  return pending.length > 0 && pending.every(d => d.kind === "ask_user_questions" && d.addresseeAgentId &&
    !d.addresseeUserId && d.resolverPolicy !== "human_only" && d.effectiveResolverPolicy !== "human_only") &&
    !r.approvals.some(a => ["pending", "revision_requested", "rejected"].includes(a.status)) &&
    ((overdue(r.issue, now, 1) && pending.some(d => d.createdAt && weekdaysElapsed(d.createdAt, now, 1))) ||
      pending.some(d => {
        const run = r.issue.recentRuns?.find(x => x.agentId === d.addresseeAgentId);
        return run?.status === "failed" && Date.parse(run.startedAt ?? "") >= Date.parse(d.createdAt ?? "") &&
          Date.parse(run.finishedAt ?? "") <= now - 15 * 60_000 && !(Date.parse(run.scheduledRetryAt ?? "") > now);
      }));
}

function resolved(r: RecordSet, now: number) {
  const latest = [
    ...r.decisions.filter(d => !d.dismissedAt).map(d => ({ time: Date.parse(d.resolvedAt || d.createdAt || ""), status: d.status })),
    ...r.approvals.map(a => ({ time: Date.parse(a.updatedAt || ""), status: a.status })),
  ].sort((a, b) => b.time - a.time)[0];
  return latest && ["answered", "accepted", "approved"].includes(latest.status) &&
    latest.time >= Date.parse(r.issue.createdAt ?? "") && latest.time <= now - 15 * 60_000 &&
    Date.parse(r.issue.updatedAt) <= latest.time + 15 * 60_000;
}

const access = /(?:\bgh auth login\b|not logged (?:in|into)|nicht (?:bei .{1,20} )?angemeldet|permission denied|access denied|unauthorized|authentication (?:failed|required)|zugriff (?:fehlt|verweigert|gesperrt)|fehlende[rn]? (?:zugriff|berechtigung|bindung)|(?:http|status)\s*(?:401|403)\b|configuration_incomplete)/i;
const reduced = /(?:deaktiviert|ausgeschlossen|zurückgestellt|nicht (?:enthalten|aktiv|ausgerollt)|disabled|excluded|out of scope|deferred|preview.only|staging.only|nur (?:auf )?(?:staging|preview)|nicht produktiv|not (?:enabled|deployed|included))/i;
const lookup = /(?:projektname|deployment.id|commit.sha|env.namen|auslesen|nachweis liefern|technical lookup|project name|read.back|environment variable names)/i;
const optional = /(?:kein (?:blocker|hindernis)|nicht blockierend|not (?:a )?block(?:er|ing)|already (?:provided|answered)|bereits (?:belegt|beantwortet|geliefert))/i;
const ids = (s: string) => s.match(/\b(?:dpl_[a-zA-Z0-9]{10,}|[0-9a-f]{12,40})\b/g) ?? [];
const latestNotes = (r: RecordSet) => r.comments.filter(c => !c.deletedAt)
  .sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 5);

function stalledAssignment(r: RecordSet): "workspace" | "unchanged" | null {
  const i = r.issue;
  if (!i.assigneeAgentId || i.assigneeUserId || !["in_progress","blocked"].includes(i.status)) return null;
  const [last, previous] = latestNotes(r);
  if (!last || last.authorAgentId !== i.assigneeAgentId) return null;
  const text = last.body.trim().slice(0,4000);
  if ((i.projectId === null || i.projectWorkspaceId === null) &&
      /(?:does not match the assigned project workspace|keinem Projekt zugeordnet|kein(?:en)? Projekt-Workspace|no project (?:workspace|assigned))/i.test(text)) return "workspace";
  if (waiting(r) || !previous || !last.createdByRunId || !previous.createdByRunId ||
      last.createdByRunId === previous.createdByRunId || previous.authorAgentId !== i.assigneeAgentId ||
      last.body.trim() !== previous.body.trim() || !/nichts neues|keine neue information|ohne aktion|no (?:change|action|new information)/i.test(text)) return null;
  return [last, previous].every(note => i.recentRuns?.some(run =>
    run.runId === note.createdByRunId && run.status === "succeeded")) ? "unchanged" : null;
}

function unfinishedRun(r: RecordSet, now: number) {
  const run = r.issue.recentRuns?.[0];
  const note = latestNotes(r)[0];
  if (!run?.runId || run.status !== "succeeded" || !run.finishedAt || !note ||
      note.createdByRunId !== run.runId || !r.issue.assigneeAgentId || note.authorAgentId !== r.issue.assigneeAgentId ||
      Date.parse(run.scheduledRetryAt ?? "") > now || !(Date.parse(run.finishedAt) <= now - 15 * 60_000)) return;
  // Only surface a verification hint. Even a stale human card remains an independent hold.
  if (r.decisions.some(d => d.status === "pending" && !d.dismissedAt &&
    !(Date.parse(d.createdAt ?? "") < Date.parse(run.startedAt ?? "")))) return;
  if (r.approvals.some(a => !["approved","cancelled"].includes(a.status))) return;
  if (/ich melde mich.{0,30}sobald|läuft (?:noch |jetzt )?im hintergrund|running in the background|(?:will|’ll|'ll) (?:report back|update you) (?:when|once)/i.test(note.body.slice(-600))) return note.id;
}

export function completionChecks(records: RecordSet[], now: number): Completion[] {
  const result: Completion[] = [];
  for (const {issue, document} of records) {
    const time = Date.parse(issue.completedAt ?? "");
    if (issue.status !== "done" || !issue.assigneeAgentId || active(issue) ||
        !(time >= now - 7 * day && time <= now)) continue;
    const definition = readDefinition(issue, document);
    const criteria = !document ? "missing" : !definition ? "invalid" :
      definition.criteria.some(c => c.result === "failed") ? "failed" :
      definition.criteria.some(c => c.result === "pending") ? "pending" : "recordedPass";
    const revision = definition?.document.latestRevisionId;
    result.push({ issue, completedAt: new Date(time).toISOString(), criteria,
      ...(criteria === "failed" && revision && /^[a-f0-9-]{36}$/i.test(revision) ? { failedRevision: revision } : {}) });
  }
  return result.sort((a,b) => b.completedAt.localeCompare(a.completedAt) || a.issue.id.localeCompare(b.issue.id));
}
const refs = (r: RecordSet) => [r.issue.blockerAttention?.directBlockerIssueId,
  r.issue.blockerAttention?.terminalBlockerIssueId, ...(r.issue.blockedBy ?? [])
    .filter(x => !["done", "cancelled"].includes(x.status)).map(x => x.id)].filter((id): id is string => !!id && id !== r.issue.id);

function inspect(group: RecordSet[], root: Work, now: number): ReviewCase | null {
  const findings = new Map<Reason, Finding>();
  const byId = new Map(group.map(r => [r.issue.id, r]));
  const add = (reason: Reason, source: Work, commentId?: string) => {
    if (!findings.has(reason)) findings.set(reason, { reason, source, commentId });
  };
  let pending = 0;
  const priority = Math.max(...group.map(({issue}) => issue.priority === "critical" ? 3 :
    issue.priority === "high" ? 2 : issue.priority === "medium" ? 1 : 0));
  const open = group.filter(r => r.issue.status !== "done");
  const userTasks = open.filter(r => r.issue.assigneeUserId && !humanReview(r.issue) && !active(r.issue) && !waiting(r) && !scheduled(r.issue, now));
  const recent = open.map(r => ({ row: r, comments: latestNotes(r) }));
  // A sibling may still have actionable work while a different branch is busy.
  const busy = (r: RecordSet) => active(r.issue) || scheduled(r.issue, now) || waiting(r);
  for (const r of group) {
    const i = r.issue;
    const def = readDefinition(i, r.document);
    if (r.document && !def && !active(i)) add("definition", i);
    const unverified = def?.criteria.filter(c => c.result === "pending") ?? [];
    pending += unverified.length;
    if (def?.criteria.some(c => c.result === "failed") && !active(i)) add("failed", i);
    if (unverified.length && !active(i)) {
      if (i.status === "done") add("scope", i);
      else {
        const excluded = recent.find(({row, comments}) =>
          [row.issue.title, row.issue.description ?? "", comments[0]?.body ?? ""].some(s => reduced.test(s.slice(0,4000))));
        if (excluded || unverified.some(c => reduced.test(c.evidence))) {
          add("scope", excluded?.row.issue ?? i, excluded && reduced.test(excluded.comments[0]?.body ?? "") ? excluded.comments[0].id : undefined);
        }
      }
    }
    // Repeated failures surface even while a retry runs, because the retry usually repeats them.
    if (i.status !== "done" && stuckRuns(i.recentRuns).stuck) add("stuck", i);
    if (i.status === "done" || active(i) || scheduled(i, now)) continue;
    if (humanReview(i)) {
      if (!waiting(r) && overdue(i, now, 1) && open.some(other => refs(other).includes(i.id))) add("humanReview", i);
      continue;
    }
    if (r.decisions.some(d => d.status === "pending" && !d.dismissedAt && d.addresseeAgentId &&
        !d.addresseeUserId && d.effectiveResolverPolicy === "human_only" &&
        (d.kind === "request_confirmation" || d.kind === "ask_user_questions"))) {
      add("recipient", i);
      continue;
    }
    if (repeatedWait(r)) {
      add("retryWait", i);
      continue;
    }
    // A provider approval request must not hide an earlier local denial.
    // This is a prompt to reconcile the evidence, never authority to grant access.
    if (r.decisions.some(d=>d.status==="pending" && !d.dismissedAt && !d.addresseeAgentId &&
        d.effectiveResolverPolicy==="human_only" && /\b(graph|consent|zustimmung)\b/i.test(
          [d.title,d.payload?.prompt,d.payload?.questions?.[0]?.prompt].join(" "))) &&
        latestNotes(r).some(c=>/\boperation_forbidden\b/.test(c.body))) {
      add("localCheck",i);
      continue;
    }
    if (!waiting(r) && missedUnblock(i)) {
      add("unblockStart", i);
      continue;
    }
    if (r.pausedAssignee && !waiting(r) && i.assigneeAgentId && !i.assigneeUserId &&
        !refs(r).length && !i.blockerAttention?.unresolvedBlockerCount && !i.scheduledRetry) {
      add("paused", i);
      continue;
    }
    const assignment = stalledAssignment(r);
    if (assignment) add(assignment, i, latestNotes(r)[0].id);
    const unfinished = unfinishedRun(r, now);
    if (unfinished) add("unfinished", i, unfinished);
    if (waiting(r)) {
      if (i.assigneeAgentId && !i.assigneeUserId && overdueQuestion(r, now)) add("internal", i);
      continue;
    }
    if (i.status === "blocked" && i.assigneeAgentId && !i.assigneeUserId &&
        i.activeRecoveryAction?.status === "active" && i.activeRecoveryAction.cause === "execution_review_participant_recovery") {
      add("review", i);
      continue;
    }
    const linked = refs(r);
    const related = open.filter(t => linked.includes(t.issue.id) || refs(t).includes(i.id));
    if (related.some(busy) || linked.some(id => !byId.has(id))) continue;
    const notes = latestNotes(r);
    const technicalWait = userTasks.some(t => linked.includes(t.issue.id));
    if (i.status === "blocked" || technicalWait || overdue(i, now)) {
      const problem = notes.find(c => access.test(c.body.slice(0,4000)));
      if (problem && (problem === notes[0] || technicalWait)) add("access", i, problem.id);
      const recovery = i.activeRecoveryAction;
      if (recovery?.status === "active" && access.test(recovery.kind + " " + recovery.cause)) add("access", i);
      if (resolved(r, now) && (!linked.length || technicalWait)) add("answered", i);
    }
    // A person's open task that holds up other work and has been idle for a weekday.
    if (i.assigneeUserId && open.some(other => refs(other).includes(i.id)) && overdue(i, now, 1)) add("waiting", i);
    if (i.assigneeUserId && (lookup.test(i.title + " " + i.description) ||
        open.some(other => refs(other).includes(i.id)))) {
      add("handoff", i);
      const needles = new Set(ids(i.description ?? ""));
      for (const other of open.filter(x => refs(x).includes(i.id))) {
        const note = latestNotes(other).find(c => optional.test(c.body));
        if (note) add("evidence", other.issue, note.id);
      }
      for (const other of group.filter(x => x !== r)) {
        const evidence = readDefinition(other.issue, other.document)?.criteria.map(c => c.evidence).join(" ") ?? "";
        if (ids(evidence).some(id => needles.has(id))) add("evidence", other.issue);
      }
    }
    if (i.assigneeUserId || linked.length || open.some(t => t.issue.parentId === i.id && busy(t))) continue;
    if (!i.assigneeAgentId && i.status !== "in_review") add("unowned", i);
    if (overdue(i, now)) add("stale", i);
    else if (i.status === "blocked" && i.blockerAttention?.state !== "covered") add("stopped", i);
  }
  if (!findings.size) return null;
  const sorted = [...findings.values()].sort((a,b) => strength[b.reason] - strength[a.reason]);
  return { root, findings: sorted, priority, pending, since: activityBasis(root) };
}

// Connect only explicit relationships inside this visible snapshot. Cycles have a stable representative.
export function review(records: RecordSet[], now: number): ReviewCase[] {
  const all = new Map(records.map(r => [r.issue.id, r]));
  const adjacent = new Map(records.map(r => [r.issue.id, new Set<string>()]));
  for (const row of records) {
    if (row.issue.status === "done") continue;
    for (const id of [row.issue.parentId, ...refs(row)]) {
      if (!id || !all.has(id) || all.get(id)?.issue.status === "done") continue;
      adjacent.get(id)?.add(row.issue.id);
      adjacent.get(row.issue.id)?.add(id);
    }
  }
  const seen = new Set<string>();
  const results: ReviewCase[] = [];
  for (const {issue} of records) {
    if (seen.has(issue.id)) continue;
    const group: RecordSet[] = [];
    const stack = [issue.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      group.push(all.get(id)!);
      for (const linked of adjacent.get(id)!) stack.push(linked);
    }
    const rank = (i: Work) => Number(!i.parentId) * 4 + Number(i.scope === "board") * 2 + Number(i.status === "blocked");
    group.sort((a,b) => rank(b.issue) - rank(a.issue) || a.issue.id.localeCompare(b.issue.id));
    const item = inspect(group, group[0].issue, now);
    if (item) results.push(item);
  }
  return results.sort((a,b) => b.priority - a.priority || strength[b.findings[0].reason] - strength[a.findings[0].reason]
    || Date.parse(a.since) - Date.parse(b.since) || a.root.id.localeCompare(b.root.id));
}
