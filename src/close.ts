import { visible, type Work, type Decision } from "./blockers.ts";
import { assess, readDefinition, taskOwner, type Approval, type Details, type Issue, type IssueDocument, type Related } from "./outcomes.ts";
import type { Read } from "./scan.ts";
import { ancestry } from "./lineage.ts";

type Task = Work;
type Request = { company: string; agent: string; task: string; updatedAt: string; evidence: string; german: boolean;
  receiptComment?: string };
type Write = (path: string, value: {status:"done";comment:string}) => Promise<unknown>;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const open = (item: Related) => !["done","cancelled"].includes(item.status);

export function reviewHeld(issue: Issue, userId?: string | null) {
  const state = issue.executionState;
  const participant = state?.currentParticipant;
  if (state?.status === "pending" && participant?.type === "user" && userId && participant.userId === userId)
    return false;
  return !!participant || (!!issue.executionPolicy?.stages?.length && state?.status !== "approved") ||
    !!(state?.status && !["idle","completed","approved"].includes(state.status));
}

export function humanClose(details: Details, user: string | null | undefined, companyOwner: boolean) {
  const {issue,document} = details;
  const owner = !!user && taskOwner(issue) === user;
  const {definition} = assess(issue,details);
  if (!user || (!owner && (!companyOwner || issue.status === "done"))) return "owner";
  if (definition?.criteria.some(c => c.result === "failed")) return "failed";
  if (details.pendingDecision || reviewHeld(issue,user) || issue.activeRun || issue.executionRunId ||
      issue.scheduledRetry || issue.executionBlocker || details.runs.length || details.children.some(open) ||
      issue.blockedBy?.some(open) || issue.blockerAttention?.unresolvedBlockerCount ||
      details.approvals.some(a => !["approved","cancelled"].includes(a.status)) ||
      ["blocked","cancelled"].includes(issue.status) || (document && !definition) ||
      (!owner && definition?.criteria.some(c => c.result !== "passed"))) return "held";
  return owner ? "confirm" : "close";
}

export function pendingDecision(decisions: Decision[]) {
  // Dismissing an inbox item does not resolve a pending interaction on the task.
  return decisions.some(d => d.status === "pending" ||
    (!d.dismissedAt && !["accepted","answered","cancelled","superseded"].includes(d.status)));
}

// The coordinator records its own finding and never writes an owner's Definition of Done.
export async function closeVerified(req: Request, read: Read, patch: Write) {
  const {company,agent,task,updatedAt} = req;
  const hold = (reason: string) => ({task,state:"held",reason});
  const proof = req.evidence.trim();
  if (!uuid.test(company) || !uuid.test(agent) || !/^[A-Z][A-Z0-9]{0,20}-\d+$/.test(task) ||
      !Number.isFinite(Date.parse(updatedAt)) || !proof || proof.length > 2000)
    return hold("missing_reference_or_evidence");
  const me = await read<{id:string;companyId:string;role:string}>("/agents/me");
  if (me.id !== agent || me.companyId !== company || me.role !== "ceo") return hold("coordinator_required");
  const root = "/companies/" + company;
  const projects = await read<{id:string;name:string;visibility:string}[]>(root + "/projects");
  const allowed = new Set(projects.filter(p => p.visibility === "open" && !/liberty/i.test(p.name)).map(p => p.id));
  const eligible = (i:Task) => uuid.test(i.id) && i.identifier === task && visible(i,company,allowed) &&
    !/liberty/i.test([i.title,i.description,i.project?.name].join(" ")) && i.updatedAt === updatedAt &&
    ["todo","in_progress","in_review"].includes(i.status) && !!i.assigneeAgentId && !i.assigneeUserId &&
    !i.activeRun && !i.executionRunId && !i.scheduledRetry && !i.executionBlocker && !i.monitorNextCheckAt &&
    !i.blockerAttention?.unresolvedBlockerCount && !i.blockedBy?.some(open) &&
    i.activeRecoveryAction?.status !== "active" && !reviewHeld(i);
  const issue = await read<Task>("/issues/" + task);
  if (!eligible(issue)) return hold("changed_or_protected");
  const base = "/issues/" + issue.id;
  const [approvals, decisions, live, children, docs] = await Promise.all([
    read<Approval[]>(base + "/approvals"), read<Decision[]>(base + "/interactions"),
    read<unknown[]>(base + "/live-runs"),
    read<Related[]>(root + "/issues?parentId=" + issue.id + "&status=backlog,todo,in_progress,in_review,blocked&limit=1"),
    read<{items:{issueId:string;document:IssueDocument|null}[]}>(root +
      "/issue-documents?key=definition-of-done&issueIds=" + issue.id + "&includeBody=true"),
  ]);
  if (live.length || children.length || pendingDecision(decisions) ||
      approvals.some(a => !["approved","cancelled"].includes(a.status))) return hold("pending_work_or_decision");
  const entry = docs.items.length === 1 && docs.items[0];
  if (!entry || entry.issueId !== issue.id || (entry.document !== null &&
      !readDefinition(issue,entry.document)?.criteria.every(c => c.result === "passed")))
    return hold("criteria_unconfirmed");
  // The reviewer verifies the actual external receipt. Bind the reference to this task and its specialist.
  let receipt = "";
  if (req.receiptComment || /\b(versand|versenden|senden|abschicken|send|forward|zahlung|payment|überweisen|produktivsetzung|go.live|auth.?code[s]?)\b/i.test(issue.title)) {
    if (!req.receiptComment || !uuid.test(req.receiptComment)) return hold("verify_external_action");
    const notes = await read<{id:string;issueId:string;companyId:string;authorAgentId:string;deletedAt?:string;body:string}[]>(
      base + "/comments?order=desc&limit=100");
    if (!notes.some(n => n.id === req.receiptComment && n.issueId === issue.id && n.companyId === company &&
        n.authorAgentId === issue.assigneeAgentId && !n.deletedAt && n.body?.trim())) return hold("verify_external_action");
    receipt = "\n\n[" + (req.german ? "Geprüfter Beleg" : "Verified receipt") + "](/issues/" + task + "#comment-" + req.receiptComment + ")";
  }
  const fresh = await read<Task>(base);
  if (!eligible(fresh) || fresh.id !== issue.id || fresh.status !== issue.status ||
      fresh.assigneeAgentId !== issue.assigneeAgentId || fresh.title !== issue.title || fresh.description !== issue.description)
    return hold("changed_or_protected");
  if (fresh.parentId!==issue.parentId || await ancestry(read,company,allowed)(fresh)!=="clear")
    return hold("cancelled_or_unverified_parent");
  const comment = (req.german ? "Ergebnis geprüft. " : "Delivery verified. ") + proof + receipt;
  await patch(base,{status:"done",comment});
  const after = await read<Task>(base);
  return {task,state:after.companyId === company && after.id === issue.id && after.status === "done" ? "closed" : "check_status"};
}
