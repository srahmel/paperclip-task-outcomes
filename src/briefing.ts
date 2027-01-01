import type { Report, Work } from "./blockers.ts";
import { blockerCopy } from "./blocker-copy.ts";

// Only stable references and fixed action text enter a coordinator's context.
// Issue text, model output and other untrusted content remain in Paperclip.
export function briefing(report: Report, language: "de" | "en", limit = 3) {
  const copy = blockerCopy[language];
  const ref = (i: Work) => /^[A-Z][A-Z0-9]{0,20}-\d+$/.test(i.identifier) ? i.identifier : i.id;
  return {
    checked: report.checked, partial: report.partial, skipped: report.skipped,
    totalCases: report.cases.length, reviewOnly: true,
    // Keep lower-ranked routing failures visible without increasing the action budget.
    carryForward: report.cases.slice(limit).map(item => ({
      task: ref(item.root), checks: item.findings.map(f => ({task: ref(f.source), reason: copy.reasons[f.reason][0]})),
    })),
    ...(report.openReviews ? {openReviews: report.openReviews.map(i => ({task:ref(i),updatedAt:i.updatedAt}))} : {}),
    ...(report.completions ? { completions: report.completions.map(({issue, completedAt, criteria, failedRevision}) =>
      ({task: ref(issue), completedAt, criteria, ...(failedRevision ? { failedRevision } : {})})) } : {}),
    cases: report.cases.slice(0, limit).map(item => ({
      task: ref(item.root), priority: copy.priority[item.priority], pendingCriteria: item.pending,
      checks: item.findings.map(f => ({
        task: ref(f.source), reason: copy.reasons[f.reason][0], next: copy.reasons[f.reason][1],
        ...(f.commentId && /^[a-f0-9-]{36}$/i.test(f.commentId) ? {commentId: f.commentId} : {}),
      })),
    })),
  };
}
