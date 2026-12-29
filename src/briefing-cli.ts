import { briefing } from "./briefing.ts";
import { scan } from "./scan.ts";

async function main() {
  const { PAPERCLIP_API_URL, PAPERCLIP_API_KEY, PAPERCLIP_COMPANY_ID } = process.env;
  if (!PAPERCLIP_API_KEY || !PAPERCLIP_API_URL || !PAPERCLIP_COMPANY_ID ||
    !/^[a-f0-9-]{36}$/i.test(PAPERCLIP_COMPANY_ID)) throw new Error();
  const base = new URL(PAPERCLIP_API_URL);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
  if (!(base.protocol === "https:" || (local && base.protocol === "http:")) ||
      base.username || base.password || base.search || base.hash) throw new Error();
  const url = base.href.replace(/\/+$/, "").replace(/\/api$/, "") + "/api";
  const signal = AbortSignal.timeout(90_000);
  const exclusions = process.argv.slice(2).filter(s => s.startsWith("--exclude="))
    .map(s => s.slice("--exclude=".length).trim().toLowerCase()).filter(Boolean);
  const report = await scan(PAPERCLIP_COMPANY_ID, async path => {
    const response = await fetch(url + path, {
      method: "GET", signal, redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + PAPERCLIP_API_KEY, Accept: "application/json" },
    });
    if (!response.ok) throw new Error();
    return response.json();
  }, { signal, includeCompletions: true, exclude: exclusions.length ? i => exclusions.some(term =>
    [i.identifier, i.title, i.description ?? "", i.projectId ?? ""].some(value => value.toLowerCase().includes(term))) : undefined });
  console.log(JSON.stringify(briefing(report, process.argv.includes("--de") ? "de" : "en"), null, 2));
  if (report.partial) process.exitCode = 2;
}

main().catch(() => {
  console.error("Task Outcomes could not check this run. Verify the Paperclip API and assigned access. Use the existing queue.");
  process.exitCode = 1;
});
