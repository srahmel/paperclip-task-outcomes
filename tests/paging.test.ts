import { strict as assert } from "node:assert";
import { test } from "node:test";
import { assess, confirmedDefinition, readDefinition, type Issue, type IssueDocument } from "../src/outcomes.ts";
import { createStreams, hasMore, nextPage, streamSpecs, type StreamSpec } from "../src/paging.ts";

const since = new Date("2026-11-12T00:00:00Z");
const issueAt = (id: string, status: string, minute: number): Issue => ({
  id, companyId: "c", identifier: id, title: id, description: null, status, projectId: null, parentId: null,
  updatedAt: new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString(),
});

test("Recent splits open tasks from recently closed tasks and narrows statuses by outcome", () => {
  const specs = streamSpecs({ period: "recent", projectId: "p", q: " fix " }, since);
  assert.equal(specs.length, 2);
  assert.equal(specs[0].status, "backlog,todo,in_progress,in_review,blocked");
  assert.equal(specs[0].updatedSince, undefined);
  assert.equal(specs[1].status, "done,cancelled");
  assert.equal(specs[1].updatedSince, since.toISOString());
  assert.equal(specs[0].projectId, "p");
  assert.equal(specs[0].q, "fix");
  assert.deepEqual(streamSpecs({ period: "recent", outcome: "cancelled" }, since).map(({ status }) => status), ["cancelled"]);
  assert.deepEqual(streamSpecs({ period: "all", outcome: "verified" }, since).map(({ status }) => status), ["done"]);
  assert.equal(streamSpecs({ period: "all" }, since)[0].status, undefined);
});

test("Pages merge streams by latest activity and fetch each stream lazily", async () => {
  const data: Record<string, Issue[]> = {
    open: [issueAt("o1", "todo", 50), issueAt("o2", "todo", 30), issueAt("o3", "todo", 10)],
    closed: [issueAt("c1", "done", 40), issueAt("c2", "done", 20)],
  };
  const calls: string[] = [];
  const fetchPage = async (params: StreamSpec, offset: number, limit: number) => {
    calls.push(params.name + "@" + offset);
    return data[params.name].slice(offset, offset + limit);
  };
  const streams = createStreams([{ name: "open" }, { name: "closed" }]);
  const first = await nextPage(streams, 3, fetchPage, 2);
  assert.deepEqual(first.map(({ id }) => id), ["o1", "c1", "o2"]);
  assert.ok(hasMore(streams));
  const second = await nextPage(streams, 3, fetchPage, 2);
  assert.deepEqual(second.map(({ id }) => id), ["c2", "o3"]);
  assert.ok(!hasMore(streams));
  assert.deepEqual(calls, ["open@0", "closed@0", "open@2", "closed@2"]);
});

test("Owner confirmation creates or completes a Definition of Done that counts as verified", () => {
  const issue: Issue = { ...issueAt("i", "done", 0), createdByUserId: "owner", description: "Ship it." };
  const document = (body: string): IssueDocument => ({
    key: "definition-of-done", issueId: "i", body, updatedByUserId: "owner", updatedByAgentId: null, updatedAt: issue.updatedAt,
  });
  const created = confirmedDefinition(issue, null, "Checked release r42.", "Confirmed");
  const parsed = readDefinition(issue, document(created));
  assert.equal(parsed?.criteria[0].result, "passed");
  assert.equal(assess(issue, { issue, children: [], approvals: [], comments: [], runs: [], document: document(created) }).outcome, "verified");

  const pending = readDefinition(issue, document(JSON.stringify({
    version: 1, title: "i", scope: "Ship it.", criteria: [{ title: "A", result: "passed", evidence: "x" }, { title: "B", result: "pending", evidence: "" }],
  })));
  const completed = readDefinition(issue, document(confirmedDefinition(issue, pending, "Saw B.", "Confirmed")));
  assert.deepEqual(completed?.criteria.map(({ result, evidence }) => [result, evidence]), [["passed", "x"], ["passed", "Saw B."]]);

  const failed = { ...pending!, criteria: [{ title: "A", result: "failed" as const, evidence: "broken" }] };
  assert.throws(() => confirmedDefinition(issue, failed, "ok", "Confirmed"));
  assert.throws(() => confirmedDefinition(issue, null, "  ", "Confirmed"));
});
