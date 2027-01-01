import test from "node:test";
import assert from "node:assert/strict";
import {ancestry} from "../src/lineage.ts";
import {briefing} from "../src/briefing.ts";
import {reviewQueue,verifyBatch} from "../src/review-queue.ts";
import {scan,type Read} from "../src/scan.ts";
import type {Work,ReviewCase} from "../src/blockers.ts";

const company="acme";
const ceo={id:"chief",companyId:company,role:"ceo",name:"Chief"};
const row:Work={id:"1",companyId:company,identifier:"T-1",parentId:null,status:"done",visibility:"open",scope:"agent",
  projectId:null,assigneeAgentId:"specialist",title:"Report",description:"Verify",completedAt:"2026-12-13T16:00:00Z",updatedAt:"2026-12-13T16:00:00Z"};
const parent={...row,id:"2",identifier:"T-2",status:"cancelled"};
const child={...row,parentId:"2"};
const receipt={key:"coordinator-review",issueId:"1",updatedByAgentId:ceo.id,updatedAt:row.updatedAt,
  body:JSON.stringify({version:1,title:row.title,scope:row.description,completedAt:row.completedAt,decision:"evidence",reason:"Check the report"})};
function fixture(items:Work[],doc:unknown=null) {
  return (async (path:string)=>{
    if(path==="/agents/me")return ceo;
    if(path.endsWith("/agents"))return [ceo];
    if(path.endsWith("/projects"))return [];
    if(path.includes("/issue-documents?"))return {items:items.map(i=>({issueId:i.id,document:i.id==="1"?doc:null}))};
    if(path.includes("/issues?"))return items.filter(i=>path.includes("status=done")===(i.status==="done"));
    if(path==="/issues/2")return parent;
    const match=items.find(i=>["/issues/"+i.id,"/issues/"+i.identifier].includes(path));
    if(match)return match;
    throw Error("Unexpected request");
  }) as Read;
}
test("walk all parent levels and fail closed at cycles or unavailable ancestors",async()=>{
  const read=fixture([{...row,id:"3",parentId:"2"},{...row,id:"4",parentId:"4"}]);
  const check=ancestry(read,company,new Set());
  assert.equal(await check(row),"clear");
  assert.equal(await check({...row,parentId:"3"}),"cancelled");
  assert.equal(await check({...row,parentId:"4"}),"unknown");
  assert.equal(await check({...row,parentId:"5"}),"unknown");
});
test("no action, review or follow-up for cancelled ancestors, including reopened descendants",async()=>{
  const report=await scan(company,fixture([{...child,status:"todo"}]),{includeCompletions:true});
  assert.equal(report.partial,false);
  const brief=briefing(report,"de");
  assert.deepEqual(brief.stoppedChildren,["T-1"]);
  const dashboard=await scan(company,fixture([{...child,status:"todo"}]));
  assert.deepEqual(dashboard.stoppedChildren?.map(i=>i.identifier),["T-1"]);
  assert.deepEqual(brief.cases,[]);
  for(const doc of [null,receipt]){
    const queue=await reviewQueue(company,fixture([child],doc),[]);
    assert.equal(queue.stopped,1);
    assert.deepEqual(queue.reviewFirst,[]);
    assert.deepEqual(queue.followUp,[]);
  }
});
test("unchanged waits do not displace executable checks",()=>{
  const cases=["paused","humanReview","unblockStart"].map(reason=>({
    root:row,priority:1,pending:0,since:row.updatedAt,findings:[{source:row,reason}]})) as ReviewCase[];
  const result=briefing({checked:3,partial:false,skipped:0,cases},"de",1);
  assert.equal(result.waits.length,2);
  assert.match(result.cases[0].checks[0].reason,/nicht gestartet/);
});
test("return oldest three unchecked results and verify actual coordinator records",async()=>{
  const rows=[7,6,5,4].map(n=>({...row,id:String(n),identifier:"T-"+n,completedAt:"2026-12-0"+n+"T00:00:00Z"}));
  const queue=await reviewQueue(company,fixture(rows),[]);
  assert.deepEqual(queue.reviewFirst,["T-4","T-5","T-6"]);
  const check=(doc:unknown,i=row)=>verifyBatch(company,"chief",["T-1"],fixture([i],doc),[]);
  assert.ok((await check(receipt)).complete);
  for(const doc of [null,{...receipt,updatedByAgentId:"other"},{...receipt,body:"{}"}])assert.equal((await check(doc)).verified,0);
  assert.equal((await check(receipt,child)).verified,0);
  await assert.rejects(verifyBatch(company,"chief",["T-1","T-1"],fixture([row]),[]));
  await assert.rejects(verifyBatch(company,"agent",["T-1"],fixture([row]),[]));
});
