import { activityBasis, readDefinition, stuckRuns, type Approval, type Comment, type Issue, type IssueDocument, type RunRecord } from "./outcomes.ts";

export type Work = Issue & {
  visibility: string; scope: string; priority?: string; originKind?: string;
  hiddenAt?: string | null; privacyRootIssueId?: string | null; privacyParentIssueId?: string | null;
  executionRunId?: string | null; monitorNextCheckAt?: string | null;
  descriptionTruncated?: boolean;
  /** The latest runs, newest first. Read only for agent-assigned open work. */
  recentRuns?: RunRecord[];
  activeRecoveryAction?: { status: string; kind: string; cause?: string; ownerType?: string } | null;
  blockerAttention?: Issue["blockerAttention"] & {
    state?: string; terminalBlockerIssueId?: string | null; directBlockerIssueId?: string | null;
  };
};
export type Decision = {
  status: string; addresseeAgentId?: string | null; resolvedAt?: string | null;
  dismissedAt?: string | null; createdAt?: string; effectiveResolverPolicy?: string;
};
export type RecordSet = {
  issue: Work; comments: Comment[]; approvals: (Approval & { updatedAt?: string })[];
  decisions: Decision[]; document: IssueDocument | null;
};
export type Reason = "handoff" | "access" | "answered" | "evidence" | "scope" | "failed" | "stale" | "unowned" | "stopped" | "definition" |
  "waiting" | "stuck";
export type Finding = { reason: Reason; source: Work; commentId?: string };
export type ReviewCase = { root: Work; findings: Finding[]; priority: number; pending: number; since: string };
export type Report = { cases: ReviewCase[]; skipped: number; checked: number; partial: boolean };

export function visible(i: Work, company: string, projects: Set<string>) {
  // Open handoffs retain a privacy parent too. Only a privacy root or private visibility denotes inherited privacy.
  return i.companyId === company && i.visibility === "open" && !i.privacyRootIssueId &&
    !i.hiddenAt && (i.scope === "agent" || i.scope === "board") && i.originKind !== "routine_execution" &&
    (!i.projectId || projects.has(i.projectId));
}

const active = (i: Work) => Boolean(i.executionRunId || (i.activeRun && ["queued", "running"].includes(i.activeRun.status)));
const scheduled = (i: Work, now: number) => Date.parse(i.monitorNextCheckAt ?? "") > now;
const strength: Record<Reason, number> = {
  failed: 100, stuck: 97, waiting: 95, scope: 90, answered: 85, evidence: 80, access: 75, handoff: 70,
  definition: 60, unowned: 55, stopped: 50, stale: 45,
};
const day = 86_400_000;

// Compare at the same time of day after the given weekdays. A weekend does not consume the wait.
export function overdue(i: Work, now: number, weekdays = 2) {
  const followUp = Date.parse(i.monitorNextCheckAt ?? "");
  if (Number.isFinite(followUp)) return followUp <= now;
  let due = Date.parse(activityBasis(i));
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
  const userTasks = open.filter(r => r.issue.assigneeUserId && !active(r.issue) && !waiting(r) && !scheduled(r.issue, now));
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
    if (i.status === "done" || active(i) || waiting(r) || scheduled(i, now)) continue;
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
