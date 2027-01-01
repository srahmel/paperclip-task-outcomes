import assert from "node:assert/strict";
import test from "node:test";
import { closeVerified, humanClose } from "../src/close.ts";
import type { Details } from "../src/outcomes.ts";
import type { Read } from "../src/scan.ts";

const [company,agent,id,owner] = [1,2,3,4].map(n => "10000000-0000-4000-8000-00000000000"+n);
const updatedAt = "2026-04-04T15:00:00.000Z";
const task = "T-1";
const issue = {id,companyId:company,identifier:task,title:"Check delivery",description:"Verify the report",
  status:"in_review",visibility:"open",scope:"board",projectId:null,parentId:null,assigneeAgentId:owner,
  responsibleUserId:"requester",updatedAt};
const details:Details = {issue,children:[],runs:[],approvals:[],comments:[],document:null};
const req = {company,agent,task,updatedAt,evidence:"Compared both report totals with the signed receipt.",german:true};
const base = "/issues/"+id;
const me = {id:agent,companyId:company,role:"ceo"};
const doc = {key:"definition-of-done",issueId:id,updatedAt,updatedByAgentId:null,updatedByUserId:"requester",
  body:JSON.stringify({title:issue.title,scope:issue.description,version:1,criteria:[{title:"Totals",result:"passed",evidence:"Receipt"}]})};
async function exercise(overrides:Record<string,unknown>={}, input:Parameters<typeof closeVerified>[0]=req, writes=0, final="done") {
  const data:Record<string,unknown> = {"/agents/me":me,["/issues/"+task]:issue,[base]:issue,projects:[],
    [base+"/approvals"]:[],[base+"/interactions"]:[],[base+"/live-runs"]:[],children:[],
    docs:{items:[{issueId:id,document:null}]},...overrides};
  const read:Read = async <T>(key:string) => data[key.endsWith("/projects")?"projects":key.includes("/issue-documents?")?"docs":
    key.includes("/issues?parentId=")?"children":key] as T;
  let count=0;
  const result=await closeVerified(input,read,async (path,body) => {
    count++;
    assert.equal(path,base);
    assert.deepEqual(Object.keys(body).sort(),["comment","status"]);
    assert.equal(body.status,"done");
    assert.ok(body.comment.includes(req.evidence));
    data[base]={...issue,status:final};
  });
  assert.equal(count,writes);
  if (!writes) assert.equal(result.state,"held");
  return result.state;
}

test("a stopped assignment cannot become a verified delivery through its child",async()=>{
  const child={...issue,parentId:"parent"};
  await exercise({["/issues/"+task]:child,[base]:child,"/issues/parent":{...issue,id:"parent",status:"cancelled"}});
});

test("the coordinator records evidence on the original issue and verifies its final status",async()=>{
  assert.equal(await exercise({},req,1),"closed");
  assert.equal(await exercise({docs:{items:[{issueId:id,document:doc}]}},req,1,"in_review"),"check_status");
  await exercise({}, {...req,evidence:" "});
  await exercise({}, {...req,updatedAt:"stale"});
  await exercise({"/agents/me":{...me,role:"engineer"}});
});

test("no closure of protected, changed, busy or ambiguous work",async()=>{
  for (const change of [{status:"done"},{status:"blocked"},{status:"cancelled"},{visibility:"private"},{assigneeUserId:"user"},
    {executionState:{status:"pending"}},{executionPolicy:{stages:[{}]}},{title:"Liberty"},{activeRun:{}},
    {scheduledRetry:{}},{executionBlocker:{}},{updatedAt:"changed"},{assigneeAgentId:agent}]) await exercise({[base]:{...issue,...change}});
  const send = {...issue,title:"Auth-Codes senden"};
  await exercise({[base]:send,["/issues/"+task]:send});
  const receipt={id:agent,companyId:company,issueId:id,authorAgentId:owner,body:"Verified delivery record"};
  const notes=base+"/comments?order=desc&limit=100";
  await exercise({[notes]:[{...receipt,issueId:agent}]},{...req,receiptComment:agent});
  await exercise({[base]:send,["/issues/"+task]:send,[notes]:[receipt]},{...req,receiptComment:agent},1);
  for (const path of [base+"/approvals",base+"/interactions",base+"/live-runs","children"]) await exercise({[path]:[{status:"pending"}]});
  await exercise({[base+"/interactions"]:[{status:"pending",dismissedAt:updatedAt}]});
  for (const result of ["pending","failed"]) await exercise({docs:{items:[{issueId:id,document:{...doc,body:doc.body.replace("passed",result)}}]}});
});

test("company owners can close with their own evidence while only the requester confirms their criteria",()=>{
  assert.equal(humanClose(details,"requester",false),"confirm");
  assert.equal(humanClose(details,"other",false),"owner");
  assert.equal(humanClose(details,"board",true),"close");
  assert.equal(humanClose({...details,pendingDecision:true},"board",true),"held");
  assert.equal(humanClose({...details,document:{...doc,body:doc.body.replace("passed","failed")}},"board",true),"failed");
  const review = {...details,issue:{...issue,executionState:{status:"pending",currentParticipant:{type:"user",userId:"requester"}}}};
  assert.equal(humanClose(review,"requester",true),"confirm");
  assert.equal(humanClose(review,"board",true),"held");
});
