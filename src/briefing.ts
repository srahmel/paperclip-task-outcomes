import type { Report, Work } from "./blockers.ts";
import { blockerCopy } from "./blocker-copy.ts";

// Only stable references and fixed action text enter a coordinator's context.
// Issue text, model output and other untrusted content remain in Paperclip.
export function briefing(report: Report, language: "de" | "en", limit = 3) {
  const copy = blockerCopy[language];
  const ref = (i: Work) => /^[A-Z][A-Z0-9]{0,20}-\d+$/.test(i.identifier) ? i.identifier : i.id;
  const waits = report.cases.filter(c=>c.findings.every(f=>f.reason==="humanReview" || f.reason==="paused"));
  const actionable = report.cases.filter(c=>!waits.includes(c));
  const checks = (item: Report["cases"][number]) => item.findings.map(f=>({
    task:ref(f.source),reason:copy.reasons[f.reason][0],next:copy.reasons[f.reason][1],
    ...(f.commentId && /^[a-f0-9-]{36}$/i.test(f.commentId) ? {commentId:f.commentId} : {}),
  }));
  return {
    checked: report.checked, partial: report.partial, skipped: report.skipped,
    totalCases: report.cases.length, reviewOnly: true,
    stoppedChildren: report.stoppedChildren?.map(ref) ?? [],
    waits: waits.map(item=>({task:ref(item.root),checks:checks(item)})),
    // Keep lower-ranked routing failures visible without increasing the action budget.
    carryForward: actionable.slice(limit).map(item => ({
      task: ref(item.root), checks: item.findings.map(f => ({task: ref(f.source), reason: copy.reasons[f.reason][0]})),
    })),
    ...(report.openReviews ? {openReviews: report.openReviews.map(i => ({task:ref(i),updatedAt:i.updatedAt}))} : {}),
    ...(report.completions ? { completions: report.completions.map(({issue, completedAt, criteria, failedRevision}) =>
      ({task: ref(issue), completedAt, criteria, ...(failedRevision ? { failedRevision } : {})})) } : {}),
    cases: actionable.slice(0, limit).map(item => ({
      task: ref(item.root), priority: copy.priority[item.priority], pendingCriteria: item.pending,
      checks: checks(item),
    })),
  };
}
