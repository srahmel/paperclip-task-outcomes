import { reviewQueue, coordinatorBrief, verifyBatch } from "./review-queue.ts";
import { briefing } from "./briefing.ts";
import { scan, scanExclusions } from "./scan.ts";
import { resumeFailed } from "./resume.ts";
import { closeVerified } from "./close.ts";
import { readFileSync } from "node:fs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function main() {
  const { PAPERCLIP_API_URL, PAPERCLIP_API_KEY, PAPERCLIP_COMPANY_ID } = process.env;
  if (!PAPERCLIP_API_KEY || !PAPERCLIP_API_URL || !PAPERCLIP_COMPANY_ID ||
    !/^[a-f0-9-]{36}$/i.test(PAPERCLIP_COMPANY_ID)) throw new Error();
  const base = new URL(PAPERCLIP_API_URL);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (!(base.protocol === "https:" || (local && base.protocol === "http:")) ||
      base.username || base.password || base.search || base.hash) throw new Error();
  const url = base.href.replace(/\/+$/, "").replace(/\/api$/, "") + "/api";
  let signal = AbortSignal.timeout(process.argv.includes("--review-queue") ? 240_000 : 90_000);
  const exclusions = process.argv.slice(2).filter(s => s.startsWith("--exclude="))
    .map(s => s.slice("--exclude=".length).trim().toLowerCase()).filter(Boolean);
  const read = async (path: string) => {
    const response = await fetch(url + path, {
      method: "GET", signal, redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + PAPERCLIP_API_KEY, Accept: "application/json" },
    });
    if (!response.ok) throw new Error();
    return response.json();
  };
  const task = process.argv.find(s => s.startsWith("--resume="))?.slice(9);
  const close = process.argv.find(s => s.startsWith("--close="))?.slice(8);
  const batch = process.argv.find(s=>s.startsWith("--verify-batch="))?.slice(15);
  if (batch!==undefined) {
    if (task!==undefined || close!==undefined || process.argv.includes("--review-queue")) throw Error();
    const checked=await verifyBatch(PAPERCLIP_COMPANY_ID,process.env.PAPERCLIP_AGENT_ID??"",batch.split(","),read,exclusions);
    console.log(JSON.stringify(checked));
    if(!checked.complete)process.exitCode=2;
    return;
  }
  if (process.argv.includes("--review-queue")) {
    if (task !== undefined || close !== undefined) throw new Error();
    console.log(JSON.stringify(await reviewQueue(PAPERCLIP_COMPANY_ID, read, exclusions)));
    return;
  }
  if (task !== undefined && close !== undefined) throw new Error();
  if (task !== undefined || close !== undefined) {
    const run = process.env.PAPERCLIP_RUN_ID;
    if (!run || !uuid.test(run)) throw new Error();
    const write = async (path:string, body:Record<string,unknown>) => {
      const response = await fetch(url + path, { method: close !== undefined ? "PATCH" : "POST", signal, redirect: "error",
        headers: { Authorization: "Bearer " + PAPERCLIP_API_KEY, "X-Paperclip-Run-Id": run, "Content-Type": "application/json" },
        body: JSON.stringify(body) });
      if (!response.ok) throw new Error();
    };
    const common = {company:PAPERCLIP_COMPANY_ID, agent:process.env.PAPERCLIP_AGENT_ID ?? "", german:process.argv.includes("--de")};
    const result = close !== undefined ? await closeVerified({...common, task:close,
      updatedAt:process.argv.find(s => s.startsWith("--updated-at="))?.split("=")[1] ?? "",
      receiptComment:process.argv.find(s => s.startsWith("--receipt-comment="))?.split("=")[1],
      evidence:process.stdin.isTTY ? "" : readFileSync(0,"utf8")}, read,write) :
      await resumeFailed({...common, task:task!, revision: process.argv.find(s => s.startsWith("--revision="))?.slice(11) ?? "",
        gapComment: process.argv.find(s => s.startsWith("--confirmed-gap-comment="))?.split("=")[1],
        completedAt: process.argv.find(s => s.startsWith("--completed-at="))?.split("=")[1]}, read,write);
    console.log(JSON.stringify(result));
    if (result.state !== "started" && result.state !== "closed") process.exitCode = 2;
    return;
  }
  const report = await scan(PAPERCLIP_COMPANY_ID, read, { signal, includeCompletions: true, ...scanExclusions(exclusions) });
  const german = process.argv.includes("--de");
  let completionReview;
  if (process.env.PAPERCLIP_AGENT_ID && process.env.PAPERCLIP_RUN_ID) {
    signal = AbortSignal.timeout(240_000);
    try {
      completionReview = await coordinatorBrief(PAPERCLIP_COMPANY_ID, process.env.PAPERCLIP_AGENT_ID, read, exclusions, german);
      if(completionReview?.unverified)report.partial=true;
    } catch {
      report.partial = true;
      completionReview = { partial: true, reason: "Check the paginated Done list under your own access." };
    }
  }
  console.log(JSON.stringify({ completionReview, ...briefing(report, german ? "de" : "en") }, null, 2));
  if (report.partial) process.exitCode = 2;
}

main().catch(() => {
  console.error("Task Outcomes could not verify the operation. Check the original task and run history before any retry.");
  process.exitCode = 1;
});
