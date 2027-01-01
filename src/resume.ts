import { visible, type Work, type Decision } from "./blockers.ts";
import { readDefinition, type Approval, type IssueDocument, type RunRecord } from "./outcomes.ts";
import type { Read } from "./scan.ts";
import { pendingDecision } from "./close.ts";
import { ancestry } from "./lineage.ts";

type Request = { company: string; agent: string; task: string; revision: string; german: boolean;
  gapComment?: string; completedAt?: string };
type Note = { id: string; issueId: string; companyId: string; authorAgentId?: string; body: string;
  deletedAt?: string; createdAt: string };
type Issue = Work & { executionState?: { status?: string }; scheduledRetry?: unknown; executionBlocker?: unknown };
type Post = (path: string, value: Record<string, unknown>) => Promise<unknown>;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/** Explicit coordinator action. A scan, model suggestion or unverified completion can never trigger a write. */
export async function resumeFailed(req: Request, read: Read, post: Post, now = Date.now()) {
  const { company, agent, task, revision } = req;
  const hold = (reason: string) => ({ task, state: "held", reason });
  const ref = revision || req.gapComment || "";
  if (!!revision === !!req.gapComment || !/^[A-Z][A-Z0-9]{0,20}-\d+$/.test(task) || ![company, agent, ref].every(x => uuid.test(x)))
    return hold("invalid_reference");
  const [issue, projects, me] = await Promise.all([
    read<Issue>("/issues/" + task), read<{id:string;visibility:string;name:string}[]>("/companies/" + company + "/projects"),
    read<{id:string;companyId:string}>("/agents/me"),
  ]);
  const projectIds = new Set(projects.filter(p => p.visibility === "open" && !/liberty/i.test(p.name)).map(p => p.id));
  const valid = (i: Issue) => me.id === agent && me.companyId === company && uuid.test(i.id) && i.identifier === task &&
    visible(i, company, projectIds) && !/liberty/i.test([i.title, i.description, i.project?.name].join(" ")) &&
    i.status === "done" && !!i.assigneeAgentId && uuid.test(i.assigneeAgentId) && i.assigneeAgentId !== agent && !i.assigneeUserId &&
    !i.executionRunId && !i.activeRun && !i.scheduledRetry && !i.executionBlocker && !i.monitorNextCheckAt &&
    !i.blockerAttention?.unresolvedBlockerCount && !i.blockedBy?.some(b => !["done","cancelled"].includes(b.status)) &&
    i.activeRecoveryAction?.status !== "active" && (!i.executionState?.status || ["idle","completed","approved"].includes(i.executionState.status)) &&
    Date.parse(i.completedAt ?? "") >= now - 7 * 86400000 && Date.parse(i.completedAt ?? "") <= now;
  if (!valid(issue)) return hold("not_idle_completion");
  const base = "/issues/" + issue.id;
  const [approvals, decisions, live, owner, documents, notes] = await Promise.all([
    read<Approval[]>(base + "/approvals"), read<Decision[]>(base + "/interactions"),
    read<unknown[]>(base + "/live-runs"), read<{id:string;companyId:string;status:string;name:string}>("/agents/" + issue.assigneeAgentId),
    read<{items:{issueId:string;document:IssueDocument|null}[]}>("/companies/" + company +
      "/issue-documents?key=definition-of-done&issueIds=" + issue.id + "&includeBody=true"),
    read<Note[]>(base + "/comments?order=desc&limit=100"),
  ]);
  if (live.length || owner.id !== issue.assigneeAgentId || owner.companyId !== company || owner.status !== "idle" ||
      !owner.name || !/^[\p{L}\p{M} .'-]{1,80}$/u.test(owner.name) ||
      approvals.some(a => !["approved","cancelled"].includes(a.status)) ||
      pendingDecision(decisions))
    return hold("pending_or_protected");
  const entry = documents.items.length === 1 && documents.items[0];
  if (!entry || entry.issueId !== issue.id || notes.some(n => n.body?.includes("[DoD " + ref + "]")))
    return hold("missing_or_already_returned");
  const { document } = entry;
  const note = notes[0];
  const fresh = await read<Issue>(base);
  if (!valid(fresh) || fresh.id !== issue.id || fresh.assigneeAgentId !== owner.id ||
      fresh.updatedAt !== issue.updatedAt || fresh.completedAt !== issue.completedAt)
    return hold("stale_or_unconfirmed");
  if (revision) {
    if (document?.latestRevisionId !== revision || !readDefinition(fresh, document)?.criteria.some(c => c.result === "failed"))
      return hold("stale_or_unconfirmed");
  } else if (document !== null || !fresh.description?.trim() || req.completedAt !== fresh.completedAt ||
      note?.id !== ref || note.authorAgentId !== owner.id || note.companyId !== company || note.issueId !== issue.id ||
      note.deletedAt || !note.body?.trim() || !(Date.parse(note.createdAt) >= Date.parse(fresh.completedAt!))) {
    return hold("stale_or_unconfirmed");
  }
  if (fresh.parentId!==issue.parentId || await ancestry(read,company,projectIds)(fresh)!=="clear")
    return hold("cancelled_or_unverified_parent");
  // Agent comments have no host idempotency key. Never replay a write after an ambiguous response.
  const source = revision ? (req.german ? "die fehlgeschlagenen Kriterien im Dokument „Definition of Done“" :
    "the failed criteria in the Definition of Done") : (req.german ?
    "deinen letzten Abschlussbericht gegen den ursprünglichen Auftrag" : "your last completion note against the original request");
  const body = req.german
    ? `Bitte prüfe ${source}. Behebe die festgestellte Lücke und belege das Ergebnis hier. Bestehende Freigaben bleiben erforderlich. Keine externe Aktion wiederholen.`
    : `Check ${source}. Correct the verified gap and provide evidence on this task. Preserve approvals and do not repeat external actions.`;
  const address = (req.german ? "An " : "To ") + owner.name + "\n\n";
  await post(base + "/comments", { reopen: true, resume: true, body: address + body + "\n\n<!-- [DoD " + ref + "] -->" });
  const [after, runs] = await Promise.all([read<Issue>(base), read<(RunRecord & {agentId?: string})[]>(base + "/runs")]);
  const run = runs.find(r => r.agentId === owner.id && Date.parse(r.startedAt ?? "") >= now);
  return { task, state: after.assigneeAgentId !== owner.id ? "assignment_changed" :
    run?.status === "running" ? "started" : run ? "check_result" : "start_unconfirmed", status: after.status };
}
