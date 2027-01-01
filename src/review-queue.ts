import { coordinatorFor } from "./api.ts";
import type { Work } from "./blockers.ts";
import { REVIEW_KEY, readReview, type IssueDocument } from "./outcomes.ts";
import type { Read } from "./scan.ts";
import { ancestry } from "./lineage.ts";

type Project = { id: string; name: string; visibility: string };
type Batch = { items: { issueId: string; document: IssueDocument | null }[] };

// Keep the routine read-only. Only fixed guidance and task references enter its briefing.
export async function coordinatorBrief(company: string, agent: string, read: Read, exclusions: string[], german: boolean) {
  const me = await read<{ id: string; companyId: string; role: string }>("/agents/me");
  if (!agent || me.id !== agent || me.companyId !== company || me.role !== "ceo") return undefined;
  const queue = await reviewQueue(company, read, exclusions);
  return {
    verify: queue.reviewFirst.length ? "--verify-batch="+queue.reviewFirst.join(",") : null,
    ...queue,
    next: german
      ? "Im beauftragten Umfang neue und alte Abschlüsse einzeln prüfen. Vorher laufende Prüfungen und Ausschlüsse abgleichen. Auch bei Routinen Auftrag, Pflichtquellen, Belege und offene Entscheidungen prüfen. Keine doppelte Arbeit. Keine persönliche Abnahme ersetzen."
      : "Within the assignment, review new and old completions individually. Check active reviews and exclusions first. Verify scope, required sources, evidence and pending decisions even for routine results. Preserve personal acceptance.",
    record: {
      method: "PUT", path: "/issues/{id}/documents/coordinator-review", format: "markdown",
      baseRevisionId: "null on creation, current revision for your own correction",
      body: "JSON string with version 1, exact title, scope (full description or empty string), completedAt from the current issue, decision (accepted, rework or evidence), reason (specific evidence or gap, owner and next step). Read back and verify.",
    },
    followUpAction: german
      ? "Fehlende Belege intern beschaffen, Nacharbeit am Original koordinieren und Ergebnis nachprüfen. Offene Fälle im nächsten Durchlauf fortsetzen. Nur zwingende persönliche Freigaben oder unvermeidbare Grenzfälle an den Auftraggeber geben. Keine Freigabe aus der Liste ableiten."
      : "Obtain missing evidence internally, coordinate corrections on the original issue and verify delivery. Carry unfinished reviews forward. Escalate only required personal approvals or unavoidable exceptions. No approval is implied.",
  };
}

// This index tracks receipts only. Acceptance still requires the live detail checks.
export async function reviewQueue(company: string, read: Read, exclusions: string[]) {
  const base = "/companies/" + encodeURIComponent(company);
  const coordinator = coordinatorFor(company, await read(base + "/agents"));
  if (!coordinator) throw new Error("Missing unique coordinator");
  const excluded = (value: string) => exclusions.some(term => value.toLowerCase().includes(term));
  const projects = new Set((await read<Project[]>(base + "/projects"))
    .filter(p => p.visibility === "open" && !excluded(p.name)).map(p => p.id));
  const rows = new Map<string, Work>();
  const query = new URLSearchParams({ status: "done", sortField: "id", sortDir: "asc", limit: "100" });
  for (;;) {
    const page = await read<Work[]>(base + "/issues?" + query);
    for (const i of page) {
      if (i.companyId === company && i.status === "done" && i.visibility === "open" && !i.privacyRootIssueId &&
          !i.hiddenAt && /^[A-Z][A-Z0-9]{0,20}-\d+$/.test(i.identifier) &&
          ["agent", "board"].includes(i.scope) && (!i.projectId || projects.has(i.projectId)) &&
          ![i.identifier, i.title, i.projectId ?? ""].some(excluded)) rows.set(i.id, i);
    }
    if (page.length < 100) break;
    const cursor = page.at(-1)?.id;
    if (!cursor || cursor <= (query.get("afterId") ?? "")) throw new Error("Incomplete issue index");
    query.set("afterId", cursor);
  }
  const counts = { accepted: 0, evidence: 0, rework: 0 };
  // A mention in a description can be an explicit exclusion in a routine.
  const pending: Work[] = [];
  const followUp: string[] = [];
  const lineage=ancestry(read,company,projects,rows);
  let stopped=0;
  let unverified=0;
  const ids = [...rows.keys()];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const params = new URLSearchParams({ key: REVIEW_KEY, issueIds: batch.join(","), includeBody: "true" });
    const { items } = await read<Batch>(base + "/issue-documents?" + params);
    const docs = new Map(items.map(item => [item.issueId, item.document]));
    for (const id of batch) {
      if (!docs.has(id)) throw new Error("Incomplete receipt index");
      const issue = rows.get(id)!;
      const doc = docs.get(id);
      // The list shortens long descriptions. A subsequent edit requires another look.
      const review = doc && Date.parse(doc.updatedAt) >= Date.parse(issue.updatedAt)
        ? readReview(issue, doc, coordinator, issue.descriptionTruncated === true) : null;
      if (issue.parentId && review?.decision!=="accepted") {
        const state=await lineage(issue);
        if (state==="cancelled") {stopped++; continue;}
        if (state!=="clear") {unverified++;continue;}
      }
      if (!review) pending.push(issue);
      else {
        counts[review.decision]++;
        if (review.decision !== "accepted") followUp.push(issue.identifier);
      }
    }
  }
  pending.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  const reviewFirst=pending.slice().reverse().filter(i=>!excluded(i.description??"")).slice(0,3).map(i=>i.identifier);
  return { total: rows.size, stopped, unverified, reviewFirst, receipts: counts, pending: pending.length, followUp,
    checkScope: pending.filter(i => excluded(i.description ?? "")).map(i => i.identifier),
    newest: pending.slice(0, 20).map(i => i.identifier),
    oldest: pending.slice(20).slice(-20).reverse().map(i => i.identifier) };
}

export async function verifyBatch(company:string,agent:string,tasks:string[],read:Read,exclusions:string[]) {
  if (!agent || tasks.length<1 || tasks.length>3 || new Set(tasks).size!==tasks.length ||
    tasks.some(t=>!(/^[A-Z][A-Z0-9]{0,20}-\d+$/).test(t))) throw Error("Invalid batch");
  const me=await read<{id:string;name:string;role:string;companyId:string}>("/agents/me");
  if (me.companyId!==company || me.id!==agent || me.role!=="ceo") throw Error("Coordinator required");
  const base="/companies/"+encodeURIComponent(company);
  const excluded=(s:string)=>exclusions.some(term=>s.toLowerCase().includes(term));
  const projects=new Set((await read<Project[]>(base+"/projects")).filter(p=>p.visibility==="open" &&
    !excluded(p.name) && !excluded(p.id)).map(p=>p.id));
  const lineage=ancestry(read,company,projects);
  const missing:string[]=[];
  for (const task of tasks) {
    const i=await read<Work>("/issues/"+task);
    if (i.companyId!==company || i.identifier!==task || i.status!=="done" || i.visibility!=="open" ||
      i.hiddenAt || i.privacyRootIssueId || !["board","agent"].includes(i.scope) ||
      (i.projectId && !projects.has(i.projectId)) || [i.title,i.description??"",task].some(excluded) ||
      await lineage(i)!=="clear") {missing.push(task);continue;}
    const params=new URLSearchParams({key:REVIEW_KEY,issueIds:i.id,includeBody:"true"});
    const {items}=await read<Batch>(base+"/issue-documents?"+params);
    const doc=items.find(row=>row.issueId===i.id)?.document;
    if (!doc || !(Date.parse(doc.updatedAt)>=Date.parse(i.updatedAt)) || !readReview(i,doc,me)) missing.push(task);
  }
  return {verified:tasks.length-missing.length,missing,complete:missing.length===0};
}
