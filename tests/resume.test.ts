import assert from "node:assert/strict";
import test from "node:test";
import { resumeFailed } from "../src/resume.ts";
import { completionChecks, review, type RecordSet } from "../src/blockers.ts";

const now = Date.parse("2026-03-04T15:00Z");
const completedAt = new Date(now - 3600000).toISOString();
const [company, agent, owner, id, revision, gapComment] = [1,2,3,4,5,6].map(n => "10000000-0000-4000-8000-00000000000" + n);
const req = { company, agent, task: "T-1", revision, german: true };
const issue = { companyId: company, id, identifier: req.task, title: "Work", description: "Deliver", projectId: null,
  parentId: null, visibility:"open", scope:"board", responsibleUserId:"owner", updatedAt:completedAt, completedAt,
  status:"done", assigneeAgentId:owner };
const document = { key:"definition-of-done", latestRevisionId:revision, issueId:id, updatedByUserId:"owner",
  updatedByAgentId:null, updatedAt:completedAt, body:JSON.stringify({version:1,title:issue.title,scope:issue.description,
    criteria:[{title:"File",result:"failed",evidence:"File is empty"}]}) };
const record = {issue,document,comments:[],approvals:[],decisions:[]};
const note = {id:gapComment,companyId:company,issueId:id,createdAt:completedAt,body:"Report",authorAgentId:owner};
const gap = {...req,revision:"",completedAt,gapComment};
const base = "/issues/" + id;
const docPath = "/companies/" + company + "/issue-documents?key=definition-of-done&issueIds=" + id + "&includeBody=true";
const notes = base + "/comments?order=desc&limit=100";
const missing = {[docPath]:{items:[{issueId:id,document:null}]}};
async function exercise(overrides:Record<string,unknown>={}, input:Parameters<typeof resumeFailed>[0]=req, expected=0) {
  const data:Record<string,unknown> = {"/issues/T-1":issue, [base]:issue, "/agents/me":{id:agent,companyId:company},
    ["/companies/"+company+"/projects"]:[], ["/agents/"+owner]:{id:owner,name:"Specialist",status:"idle",companyId:company},
    [base+"/approvals"]:[],[base+"/interactions"]:[],[base+"/live-runs"]:[], [notes]:[note],
    [docPath]:{items:[{issueId:id,document}]},[base+"/runs"]:[{agentId:owner,status:"running",startedAt:new Date(now).toISOString()}],
    ...overrides };
  let writes = 0;
  const result = await resumeFailed(input, async <T>(key:string) => data[key] as T, async (path, body) => {
    writes++;
    assert.equal(path,base+"/comments");
    assert.ok(body.reopen && body.resume && !body.interrupt);
    data[base] = {...issue,status:"in_progress"};
  },now);
  assert.equal(writes,expected);
  if (!expected) assert.equal(result.state,"held");
  return result.state;
}

test("return one failed revision and verify a run, not merely a successful comment", async () => {
  assert.equal(completionChecks([record],now)[0].failedRevision,revision);
  assert.equal(await exercise({},req,1),"started");
  assert.equal(await exercise({[base+"/runs"]:[]},req,1),"start_unconfirmed");
  await exercise({}, {...req,revision:gapComment});
  await exercise({[notes]:[{...note,body:"[DoD "+revision+"]"}]});
  await exercise({[docPath]:{items:[{issueId:id,document:{...document,updatedByAgentId:agent}}]}});
});
test("a missing definition requires explicit verification against the latest specialist report", async () => {
  await exercise(missing);
  await exercise({},gap);
  await exercise(missing,{...gap,completedAt:"old"});
  await exercise({...missing,[notes]:[{...note,authorAgentId:agent}]},gap);
  assert.equal(await exercise(missing,gap,1),"started");
});
test("respect assignment, recent edits, privacy, decisions and active work", async () => {
  const child = {...issue,parentId:"parent"};
  await exercise({"/issues/T-1":child,[base]:child,"/issues/parent":{...issue,id:"parent",status:"cancelled"}});
  for (const change of [{status:"in_review"},{visibility:"private"},{assigneeAgentId:agent},{description:"Liberty"},
    {updatedAt:"changed"},{scheduledRetry:{}},{executionBlocker:{}},{activeRun:{}},{assigneeUserId:"person"}])
    await exercise({[base]:{...issue,...change}});
  for (const path of ["/live-runs","/approvals","/interactions"]) await exercise({[base+path]:[{status:"pending"}]});
  await exercise({[base+"/interactions"]:[{status:"pending",dismissedAt:completedAt}]});
  await exercise({"/agents/me":{id:owner,companyId:company}});
});
test("an internal responder failure raises a check after 15 minutes, preserving protected questions", () => {
  const row:RecordSet = {...record, document:null, issue:{...issue,status:"in_review",recentRuns:[
    {agentId:owner,status:"succeeded"},{agentId:agent,status:"failed",startedAt:completedAt,finishedAt:completedAt}]},
    decisions:[{kind:"ask_user_questions",createdAt:completedAt,status:"pending",addresseeAgentId:agent}]};
  const flagged = (at:number) => review([row],at).some(c=>c.findings.some(f=>f.reason==="internal"));
  assert.equal(flagged(now-50*60000),false);
  assert.equal(flagged(now),true);
  row.decisions[0].effectiveResolverPolicy="human_only";
  assert.equal(flagged(now),false);
});
