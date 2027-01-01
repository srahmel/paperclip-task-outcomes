import assert from "node:assert/strict";
import test from "node:test";
import { review, visible, overdue, type RecordSet, type Work } from "../src/blockers.ts";
import { scan, scanExclusions, type Read } from "../src/scan.ts";
import { briefing } from "../src/briefing.ts";

const now = Date.parse("2026-02-10T12:00Z");
const old = "2026-02-05T10:00Z";
const fresh = "2026-02-10T11:00Z";
function row(id: string, fields: Partial<Work> = {}): RecordSet {
  return {
    issue: { id, companyId: "acme", identifier: "T-" + id, title: "Check the release", description: "Ship analytics",
      visibility: "open", scope: "board", status: "blocked", updatedAt: fresh, createdAt: old,
      assigneeAgentId: "coordinator", responsibleUserId: "owner", parentId: null, projectId: "project", ...fields },
    decisions: [], approvals: [], comments: [], document: null,
  };
}
function criteria(r: RecordSet, result: "failed" | "pending" | "passed" = "pending", evidence = "test receipt") {
  r.document = { key: "definition-of-done", issueId: r.issue.id, updatedAt: fresh,
    updatedByUserId: "owner", updatedByAgentId: null, body: JSON.stringify({
      version: 1, title: r.issue.title, scope: r.issue.description, criteria: [{title: "Live delivery", result, evidence}],
    }) };
}
function chain() {
  const parent = row("1", {blockerAttention: {state: "covered", directBlockerIssueId: "2", terminalBlockerIssueId: "3"}});
  const plan = row("2", {scope: "agent", parentId: "1", description: "Release with analytics disabled",
    blockerAttention: {state: "covered", terminalBlockerIssueId: "3"}});
  const lookup = row("3", {scope: "agent", parentId: "1", assigneeUserId: "user", assigneeAgentId: null, status: "todo",
    title: "Production deployment ID", description: "dpl_0123456789ab", priority: "high"});
  return {parent, plan, lookup};
}
const reasons = (...rows: RecordSet[]) => review(rows, now).flatMap(c => c.findings.map(f => f.reason));

test("local denial prompts internal reconciliation without changing an approval",()=>{
  const task=row("20",{status:"in_review"});
  const card={status:"pending",effectiveResolverPolicy:"human_only",payload:{prompt:"Graph-Zustimmung erteilen?"}};
  task.decisions=[card];
  task.comments=[{id:"a",createdAt:fresh,body:"teams-list-chats: operation_forbidden"}];
  assert.deepEqual(reasons(task),["localCheck"]);
  assert.equal(card.status,"pending");
  card.payload.prompt="Payment approval";
  assert.deepEqual(reasons(task),[]);
});

test("open-task scope exclusions do not hide routing failures or admit unrelated entity mentions", () => {
  const {exclude,excludeProject} = scanExclusions(["example","a.b"]);
  const task = row("2").issue;
  for (const description of ["Private und Example bleiben ausgeschlossen.", "Private und Example-Mails bleiben ausgeschlossen.",
    "Private und Example-Inhalte bleiben ausgeschlossen.", "Das Werkzeug schließt private und Example-Inhalte aus und prüft Daten.",
    "Check exclusion of plugin-managed agents, private mail and Example data."]) {
    const current = {...task,description};
    assert.equal(exclude!(current),false);
    assert.equal(exclude!({...current,status:"done"}),true);
    assert.equal(exclude!({...current,title:"ExAmPle work"}),true);
    assert.equal(exclude!({...current,description:description+" Include Example too."}),true);
  }
  assert.ok(excludeProject!({id:"project",visibility:"open",name:"Example only"}));
  assert.ok(exclude!({...task,description:"Private und Example sind erlaubt."}));
  assert.ok(exclude!({...task,description:"Private und Example bleiben ausgeschlossen außer heute."}));
  assert.ok(exclude!({...task,description:"Private und A.B bleiben ausgeschlossen. Collect A.B."}));
  assert.equal(exclude!({...task,description:"Work on AXB."}),false);
});

test("a workspace mismatch is actionable even when an unrelated decision remains open", () => {
  const task = row("12", {status:"in_progress", projectId:null});
  task.comments = [{id:"n",createdAt:fresh,authorAgentId:"coordinator",body:"Die Aufgabe ist keinem Projekt zugeordnet."}];
  task.decisions = [{status:"pending",effectiveResolverPolicy:"human_only"}];
  assert.deepEqual(reasons(task), ["workspace"]);
  assert.equal(task.decisions[0].status, "pending");
  task.issue.projectId = "project";
  task.issue.projectWorkspaceId = "source";
  assert.deepEqual(reasons(task), []);
  task.issue.projectWorkspaceId = null;
  task.issue.recentRuns = [{status:"queued"}];
  assert.deepEqual(reasons(task), []);
});

test("identical idle reports need two distinct successful runs of the current owner", () => {
  const task = row("13", {status:"in_progress", recentRuns:[{runId:"a", status:"succeeded"},{runId:"b", status:"succeeded"}]});
  task.comments = ["a","b"].map(id=>({id,createdAt:id==="a"?fresh:old,authorAgentId:"coordinator",createdByRunId:id,body:"Nichts Neues. Zugriff fehlt."}));
  assert.deepEqual(reasons(task), ["unchanged"]);
  task.comments[1].createdByRunId = "a";
  assert.deepEqual(reasons(task), []);
  task.comments[1].createdByRunId = "b";
  task.comments[1].body = "Progress";
  assert.deepEqual(reasons(task), []);
  task.comments[1].body = task.comments[0].body;
  task.decisions = [{status:"pending",effectiveResolverPolicy:"human_only"}];
  assert.deepEqual(reasons(task), []);
});

test("idle internal questions surface once without prompting a protected or active wait", () => {
  const task = row("1", {status:"in_review", updatedAt:old});
  const question = {kind:"ask_user_questions", status:"pending", addresseeAgentId:"ops", createdAt:old};
  task.decisions = [question, question];
  assert.deepEqual(reasons(task), ["internal"]);
  for (const change of [{addresseeAgentId:null}, {kind:"request_confirmation"}, {addresseeUserId:"owner"},
    {resolverPolicy:"human_only"}, {createdAt:fresh}]) {
    task.decisions = [{...question, ...change}];
    assert.deepEqual(reasons(task), []);
  }
  task.decisions = [question];
  task.approvals = [{id:"hold", status:"pending"}];
  assert.deepEqual(reasons(task), []);
  task.approvals = [];
  task.issue.monitorNextCheckAt = new Date(now + 1000).toISOString();
  assert.deepEqual(reasons(task), []);
  task.issue.monitorNextCheckAt = null;
  task.issue.recentRuns = [{status:"queued"}];
  assert.deepEqual(reasons(task), []);
});

test("flag only a live agent address with a conflicting effective policy", () => {
  const task = row("20", {status:"in_review"});
  const card = {kind:"request_confirmation",status:"pending",addresseeAgentId:"ops",effectiveResolverPolicy:"human_only"};
  for (const kind of ["request_confirmation","ask_user_questions"]) {
    task.decisions = [{...card,kind}];
    assert.deepEqual(reasons(task),["recipient"]);
  }
  for (const change of [{addresseeAgentId:null},{addresseeUserId:"user"},{dismissedAt:old},
    {status:"accepted"},{effectiveResolverPolicy:"anyone"},{kind:"other"}]) {
    task.decisions = [{...card,...change}];
    assert.deepEqual(reasons(task),[]);
  }
  task.decisions = [card];
  task.issue.monitorNextCheckAt = new Date(now+100).toISOString();
  assert.deepEqual(reasons(task),[]);
});

test("a human stage blocks downstream work without suggesting a transfer or an old answer", () => {
  const {parent,plan,lookup} = chain();
  plan.decisions = [{status:"answered",resolvedAt:fresh}];
  lookup.issue.updatedAt = old;
  lookup.issue.status = "in_review";
  lookup.issue.executionState = {status:"pending",currentParticipant:{type:"user",userId:"user"}};
  assert.deepEqual(reasons(parent,plan,lookup),["humanReview"]);
  lookup.issue.updatedAt = fresh;
  assert.deepEqual(reasons(parent,plan,lookup),[]);
});

test("review retries require two distinct linked pairs on this task, with a dismissed pending card", () => {
  const runs = ["1","2"].flatMap(id => [
    {agentId:"coordinator",contextIssueId:"20",runId:"retry"+id,retryOfRunId:id,status:"succeeded"},
    {agentId:"coordinator",contextIssueId:"20",runId:id,startedAt:null,status:"cancelled",errorCode:"issue_continuation_waiting_on_review"},
  ]);
  const task = row("20",{status:"in_progress",recentRuns:runs});
  assert.deepEqual(reasons(task),[]);
  task.decisions = [{status:"pending",dismissedAt:old}];
  assert.deepEqual(reasons(task),["retryWait"]);
  for (const change of [{agentId:"other"},{contextIssueId:"21"},{status:"failed"},{retryOfRunId:"2"},{runId:"retry2"}]) {
    task.issue.recentRuns = [{...runs[0],...change},...runs.slice(1)];
    assert.deepEqual(reasons(task),[]);
  }
  task.issue.recentRuns = runs.slice(0,3);
  assert.deepEqual(reasons(task),[]);
});

test("only an unstarted cancellation for the current unblock owner alerts the coordinator", () => {
  const task = row("5",{unblockDescriptor:{owner:{agentId:"ops"}}});
  const run = {status:"cancelled",agentId:"ops",createdAt:fresh,contextIssueId:"5",startedAt:null,
    invocationSource:"automation",errorCode:"issue_assignee_changed"};
  task.issue.recentRuns = [run];
  assert.deepEqual(reasons(task),["unblockStart"]);
  for (const change of [{agentId:"other"},{createdAt:old},{contextIssueId:"6"},{startedAt:fresh},{status:"succeeded"}]) {
    task.issue.recentRuns = [{...run,...change}];
    assert.deepEqual(reasons(task),["stopped"]);
  }
});

test("scan checks the current company roster, protects holds and excludes other tasks' runs", async () => {
  const task = row("1",{status:"in_review"});
  const agent = {id:"coordinator",companyId:"acme",status:"paused"};
  const read = async (path:string) => {
    if (path.endsWith("/projects")) return [{id:"project",visibility:"open"}];
    if (path.endsWith("/agents")) return [agent];
    if (path.includes("/issues?")) return path.includes("status=done") ? [] : [task.issue];
    if (path.includes("/issue-documents?")) return {items:[]};
    if (path === "/issues/1") return {...task.issue};
    if (path.endsWith("/runs")) return [{status:"failed",contextIssueId:"2",errorCode:"configuration_incomplete"}];
    if (path.endsWith("/interactions")) return task.decisions;
    return [];
  };
  const run = () => scan("acme",read as Read,{now,includeCompletions:true});
  const report = await run();
  assert.equal(report.partial,false);
  assert.deepEqual(report.cases[0].findings.map(f=>f.reason),["paused"]);
  assert.deepEqual(report.openReviews,[]);
  task.decisions = [{status:"pending"}];
  assert.deepEqual((await run()).cases,[]);
  agent.companyId = "foreign";
  task.decisions = [{status:"pending",dismissedAt:old}];
  assert.deepEqual((await run()).openReviews,[]);
  task.decisions = [];
  assert.deepEqual((await run()).cases,[]);
  assert.equal((await run()).openReviews?.length,1);
  const denied = await scan("acme",(async (path:string) => path.endsWith("/agents") ? Promise.reject(Error()) : read(path)) as Read,{now});
  assert.equal(denied.partial,true);
  assert.deepEqual(denied.cases,[]);
});

test("review recovery can be stranded after successful runs", () => {
  const task = row("2", {recentRuns:[{status:"succeeded"},{status:"succeeded"}],
    activeRecoveryAction:{status:"active",kind:"stranded_assigned_issue",cause:"execution_review_participant_recovery"}});
  assert.deepEqual(reasons(task), ["review"]);
  task.issue.activeRun = {id:"r",status:"running"};
  assert.deepEqual(reasons(task), []);
  task.issue.activeRun = null;
  task.decisions = [{status:"pending",effectiveResolverPolicy:"human_only"}];
  assert.deepEqual(reasons(task), []);
  task.decisions = [];
  task.issue.activeRecoveryAction = null;
  assert.deepEqual(reasons(task), ["stopped"]);
});

test("a promise on the last completed run is a hint, never a resolution", () => {
  const task = row("3", {status:"in_review", recentRuns:[{runId:"r", status:"succeeded",startedAt:fresh,finishedAt:fresh}]});
  task.comments.push({id:"c",createdAt:fresh,createdByRunId:"r",authorAgentId:"coordinator",
    body:"Ich melde mich, sobald es fertig ist."});
  task.decisions.push({status:"pending",createdAt:old,effectiveResolverPolicy:"human_only"});
  assert.deepEqual(reasons(task), ["unfinished"]);
  assert.equal(task.decisions[0].status, "pending");
  task.decisions[0].createdAt = fresh;
  assert.deepEqual(reasons(task), []);
  task.decisions[0].createdAt = old;
  task.issue.recentRuns![0].scheduledRetryAt = new Date(now + 1000).toISOString();
  assert.deepEqual(reasons(task), []);
  task.issue.recentRuns![0].scheduledRetryAt = null;
  task.comments[0].createdByRunId = "other";
  assert.deepEqual(reasons(task), []);
});

test("the coordinator sees recent completions without criteria separately from urgent blockers", async () => {
  const items = ["none","failed","pending","passed","invalid","previous","secret"].map(id =>
    row(id, {status:"done",completedAt:id === "previous" ? "2025-12-01T10:00Z" : fresh,
      visibility:id === "secret" ? "private" : "open"}));
  criteria(items[1],"failed");
  criteria(items[2],"pending");
  criteria(items[3],"passed");
  criteria(items[4],"passed");
  items[4].document!.updatedByAgentId = "agent";
  const read = async (path:string) => {
    if (path.endsWith("/projects")) return [{id:"project",visibility:"open"}];
    if (path.includes("/issues?")) return path.includes("status=done") ? items.map(t=>t.issue) : [];
    if (path.includes("/issue-documents?")) return {items:items.map(t=>({issueId:t.issue.id,document:t.document}))};
    return items.find(t=>path==="/issues/"+t.issue.id)?.issue;
  };
  const result = await scan("acme",read as Read,{now,includeCompletions:true});
  assert.equal(result.partial,false);
  const brief = briefing(result,"de",1);
  assert.equal(brief.cases.length,1);
  assert.deepEqual(brief.completions?.map(c=>c.criteria),["failed","invalid","missing","recordedPass","pending"]);
  assert.doesNotMatch(JSON.stringify(brief),/Check the release|test receipt|secret|previous/);
});

test("a covered chain yields one stable case, source references and an internal review brief", () => {
  const {parent, plan, lookup} = chain();
  criteria(parent, "pending", "dpl_0123456789ab");
  plan.comments.push({id:"comment", createdAt: fresh, body:"Bitte gh auth login prüfen, der dritte Punkt ist kein Blocker."});
  plan.decisions = [{status:"accepted", resolvedAt:fresh}];
  const cases = review([plan,lookup,parent], now);
  assert.deepEqual(cases, review([lookup,parent,plan], now));
  assert.equal(cases.length, 1);
  assert.equal(cases[0].root.id, "1");
  assert.equal(cases[0].priority, 2);
  assert.equal(cases[0].pending, 1);
  assert.deepEqual(cases[0].findings.map(f => f.reason), ["scope","answered","evidence","access","handoff"]);
  const text = JSON.stringify(briefing({cases, checked:3, skipped:0, partial:false}, "de"));
  assert.match(text, /Zugriff prüfen/);
  assert.match(text, /T-3/);
  assert.doesNotMatch(text, /gh auth|dpl_|Ship analytics|Production deployment ID/);
});

test("protected decisions, live execution, queues and future checks suppress handoff prompts", () => {
  for (const kind of ["approval","decision","running","queued","monitor"]) {
    const {parent,plan,lookup} = chain();
    if (kind === "approval") lookup.approvals.push({id:"a", status:"pending"});
    else if (kind === "decision") lookup.decisions.push({status:"pending", effectiveResolverPolicy:"human_only"});
    else if (kind === "monitor") lookup.issue.monitorNextCheckAt = new Date(now + 1000).toISOString();
    else lookup.issue.activeRun = {id:"r", status:kind};
    assert.deepEqual(reasons(parent,plan,lookup), [], kind);
  }
});
test("an active sibling does not suppress a separate overdue branch", () => {
  const {parent,plan,lookup} = chain();
  const running = row("4", {parentId: "1", executionRunId:"live", scope:"agent"});
  assert.deepEqual(reasons(parent,plan,lookup,running), ["handoff"]);
});
test("self-references and cycles do not hang, merge unrelated titles or hide an uncovered stop", () => {
  const a = row("1", {blockerAttention:{state:"needs_attention",terminalBlockerIssueId:"1"}});
  const b = row("2");
  assert.equal(review([a,b],now).length, 2);
  a.issue.parentId = b.issue.id;
  b.issue.parentId = a.issue.id;
  assert.equal(review([b,a],now).length, 1);
});
test("old approvals and cancelled, dismissed or superseded questions do not count as a fresh answer", () => {
  const r=row("7");
  r.decisions = [{status:"answered", resolvedAt:old}, {status:"cancelled", resolvedAt:fresh}];
  assert.deepEqual(reasons(r), ["stopped"]);
  r.decisions = [{status:"accepted",resolvedAt:fresh,dismissedAt:fresh}];
  assert.deepEqual(reasons(r), ["stopped"]);
  r.decisions = [{status:"approved",resolvedAt:old}];
  assert.deepEqual(reasons(r), ["stopped"]);
  r.comments = [{id:"x",body:"authentication failed",createdAt:fresh,deletedAt:fresh}];
  assert.deepEqual(reasons(r), ["stopped"]);
});
test("only owner evidence for the current request validates a closed delivery", () => {
  const r = row("1",{status:"done"});
  criteria(r); assert.deepEqual(reasons(r), ["scope"]);
  criteria(r,"failed"); assert.deepEqual(reasons(r), ["failed"]);
  criteria(r,"passed"); assert.deepEqual(reasons(r), []);
  r.issue.description = "changed";
  assert.deepEqual(reasons(r), ["definition"]);
  r.document!.updatedByAgentId = "agent";
  assert.deepEqual(reasons(r), ["definition"]);
});
test("weekday grace period, due monitor and date override", () => {
  const fri = row("1",{updatedAt:"2026-02-06T12:00Z",status:"in_progress"});
  assert.equal(overdue(fri.issue, now-1),false);
  assert.deepEqual(reasons(fri),["stale"]);
  fri.issue.monitorNextCheckAt = new Date(now+100).toISOString();
  assert.deepEqual(reasons(fri),[]);
  fri.issue.monitorNextCheckAt = fresh;
  assert.deepEqual(reasons(fri),["stale"]);
});
test("company access, private roots and projects, chats, hidden and routine records stay out", () => {
  const allowed = new Set(["project"]);
  for (const fields of [{visibility:"private"},{scope:"chat"},{privacyRootIssueId:"x"},{hiddenAt:fresh},
    {companyId:"foreign"},{projectId:"private"},{originKind:"routine_execution"}]) {
    assert.equal(visible(row("1",fields).issue,"acme",allowed),false);
  }
  assert.equal(visible(row("1",{privacyParentIssueId:"p",scope:"agent"}).issue,"acme",allowed),true);
});
test("partial reads cannot turn a missing decision into actionable work, and excluded tasks are never expanded", async () => {
  const {parent, plan, lookup} = chain();
  const rows = [parent,plan,lookup,row("7",{visibility:"private"}),row("8")];
  const paths: string[] = [];
  const read = async (path:string) => {
    paths.push(path);
    if (path.endsWith("/projects")) return [{id:"project",visibility:"open"}];
    if (path.includes("/issues?")) return path.includes("status=done") ? [] : rows.map(r=>r.issue);
    if (path.includes("/issue-documents?")) return {items:[]};
    if (path === "/issues/3/approvals") throw Error("denied");
    return rows.find(r => "/issues/"+r.issue.id===path)?.issue ?? [];
  };
  const report=await scan("acme",read as Read,{now,exclude:i=>i.id==="8"});
  assert.equal(report.partial,true);
  assert.equal(report.skipped,1);
  assert.equal(report.cases.length,0);
  assert.ok(!paths.some(path=>/\/issues\/[78]/.test(path)));
});
test("the queue prioritizes critical cases, preserves the limit and reports incomplete checks", () => {
  const items = [row("1"),row("2",{priority:"critical"}),row("3"),row("4")];
  const brief = briefing({cases:review(items,now),partial:true,checked:4,skipped:1},"en");
  assert.equal(brief.totalCases,4);
  assert.equal(brief.cases.length,3);
  assert.deepEqual(brief.carryForward,[{task:"T-4",checks:[{task:"T-4",reason:"No work in progress"}]}]);
  assert.equal(brief.cases[0].task,"T-2");
  assert.ok(brief.partial && brief.reviewOnly);
});

test("recent activity from the list survives full detail reads and prevents false overdue findings", async () => {
  const task = row("1",{updatedAt:old,status:"in_progress"});
  criteria(task);
  const read = async (path:string) => {
    if (path.endsWith("/projects")) return [{id:"project",visibility:"open"}];
    if (path.includes("/issues?")) {
      if (path.includes("status=done")) { assert.match(path,/view=index/); return []; }
      return [{...task.issue,lastActivityAt:fresh}];
    }
    if (path.includes("/issue-documents?")) return {items:[{issueId:"1",document:task.document}]};
    if (path === "/issues/1") return {...task.issue};
    return [];
  };
  const result = await scan("acme",read as Read,{now});
  assert.equal(result.checked,1);
  assert.deepEqual(result.cases,[]);
  criteria(task,"failed");
  assert.equal((await scan("acme",read as Read,{now})).cases[0].since,fresh);
});

test("an index entry without an owner still finds an owner-confirmed definition on the detailed task", async () => {
  const task = row("1",{status:"done"});
  criteria(task);
  const read = async (path:string) => {
    if (path.endsWith("/projects")) return [{id:"project",visibility:"open"}];
    if (path.includes("/issues?")) return path.includes("status=done") ? [{...task.issue,responsibleUserId:undefined}] : [];
    if (path.includes("/issue-documents?")) return {items:[{issueId:"1",document:task.document}]};
    if (path === "/issues/1") return {...task.issue};
    throw Error("Unexpected request");
  };
  const result = await scan("acme",read as Read,{now});
  assert.equal(result.checked,1);
  assert.equal(result.cases[0].findings[0].reason,"scope");
});

test("a person's idle task that holds up other work becomes the leading finding", () => {
  // HUM-1325: assigned to a person on 14 December and blocking HUM-1312 without activity since.
  const {parent, plan, lookup} = chain();
  lookup.issue.updatedAt = "2026-02-06T09:00Z";
  const cases = review([parent, plan, lookup], now);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].findings[0].reason, "waiting");
  assert.equal(cases[0].findings[0].source.id, "3");
  lookup.issue.updatedAt = "2026-02-09T13:00Z";
  assert.ok(!reasons(parent, plan, lookup).includes("waiting"), "less than one weekday idle");
  lookup.issue.updatedAt = "2026-02-06T09:00Z";
  lookup.decisions.push({status: "pending"});
  assert.ok(!reasons(parent, plan, lookup).includes("waiting"), "an open decision is already in the inbox");
});

test("repeated failed runs surface even while a retry is active", () => {
  // HUM-1443: two timeouts and a third run started on the same task.
  const task = row("1", {status: "in_progress", scope: "agent", executionRunId: "retry",
    recentRuns: [{status: "running"}, {status: "timed_out", errorCode: "timeout"}, {status: "timed_out", errorCode: "timeout"}]});
  assert.deepEqual(reasons(task), ["stuck"]);
  // HUM-1442: one configuration failure is enough, because a retry repeats it.
  const configured = row("2", {status: "blocked", recentRuns: [{status: "failed", errorCode: "configuration_incomplete"}]});
  assert.equal(reasons(configured)[0], "stuck");
  task.issue.recentRuns = [{status: "running"}, {status: "timed_out"}, {status: "succeeded"}];
  assert.deepEqual(reasons(task), []);
});

test("the scan reads run history for agent work and tolerates an unreadable history", async () => {
  const task = row("1", {status: "in_progress", scope: "agent", executionRunId: "retry"});
  const paths: string[] = [];
  const read = async (path: string) => {
    paths.push(path);
    if (path.endsWith("/projects")) return [{id: "project", visibility: "open"}];
    if (path.includes("/issues?")) return path.includes("status=done") ? [] : [task.issue];
    if (path.includes("/issue-documents?")) return {items: []};
    if (path === "/issues/1/runs") return [{status: "running"}, {status: "failed"}, {status: "timed_out"}];
    if (path.endsWith("/agents")) return [];
    throw Error("Unexpected request " + path);
  };
  const report = await scan("acme", read as Read, {now});
  assert.equal(report.partial, false);
  assert.equal(report.cases[0].findings[0].reason, "stuck");
  assert.ok(paths.includes("/issues/1/runs"));
  const denied = await scan("acme", (async (path: string) => path === "/issues/1/runs" ? Promise.reject(Error("denied")) : read(path)) as Read, {now});
  assert.equal(denied.partial, false);
  assert.deepEqual(denied.cases, []);
});
