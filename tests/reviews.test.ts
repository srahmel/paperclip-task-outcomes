import { strict as assert } from "node:assert";
import { test } from "node:test";
import { assess, REVIEW_KEY, type Details } from "../src/outcomes.ts";
import { coordinatorBrief, reviewQueue } from "../src/review-queue.ts";

const coordinator = { id: "chief", name: "Chief", companyId: "company", role: "ceo", status: "running" };
const issue = { id: "1", identifier: "T-1", title: "Test", description: "Line 1\nLine 2", status: "done",
  completedAt: "2026-01-02T10:00:00Z", updatedAt: "2026-01-02T10:00:01Z", projectId: null, parentId: null,
  companyId: "company", scope: "agent", visibility: "open", originKind: "routine_execution" };
const entry = { version: 1, title: issue.title, scope: issue.description, completedAt: issue.completedAt,
  decision: "accepted", reason: "Test passed on staging in run 14." };
const doc = { issueId: issue.id, key: REVIEW_KEY, body: JSON.stringify(entry), updatedByAgentId: coordinator.id,
  updatedByUserId: null, updatedAt: "2026-01-02T11:00:00Z" };
const details: Details = { issue, reviewDocument: doc, coordinator, approvals: [], children: [], runs: [], comments: [], document: null };

test("internal review is separate from owner acceptance and survives expanded newlines", () => {
  for (const decision of ["accepted", "rework", "evidence"]) {
    const body = JSON.stringify({ ...entry, decision }, null, 2).replaceAll("\\n", "\n");
    const result = assess(issue, { ...details, reviewDocument: { ...doc, body } });
    assert.equal(result.outcome, decision);
    assert.equal(result.definition, null);
    assert.equal(result.review?.reason, entry.reason);
  }
});

test("other authors, stale scope, new completion and empty reasons are ignored", () => {
  for (const changes of [{ updatedByAgentId: "other" }, { updatedByUserId: "board" }, { issueId: "2" },
    { body: JSON.stringify({ ...entry, reason: " " }) }, { body: "bad" }, { updatedAt: "2025-01-01" }]) {
    assert.equal(assess(issue, { ...details, reviewDocument: { ...doc, ...changes } }).review, null);
  }
  assert.equal(assess({ ...issue, completedAt: "2026-01-02T10:30:00Z" }, details).review, null);
  assert.equal(assess({ ...issue, description: "Line 1" }, details).review, null);
});

test("a coordinator cannot bypass approvals, human criteria, children or reviews", () => {
  for (const change of [{ pendingDecision: true }, { approvals: [{ id: "a", status: "pending" }] },
    { runs: [{ id: "r", status: "running" }] }, { children: [{ ...issue, status: "todo" }] }]) {
    assert.equal(assess(issue, { ...details, ...change }).outcome, "verification");
  }
  assert.equal(assess({ ...issue, executionState: { status: "pending" } }, details).outcome, "verification");
  const document = { ...doc, key: "definition-of-done", updatedByAgentId: null, updatedByUserId: "owner",
    body: JSON.stringify({ ...entry, criteria: [{ title: "receipt", result: "failed", evidence: "Missing" }] }) };
  assert.equal(assess({ ...issue, responsibleUserId: "owner" }, { ...details, document }).outcome, "failed");
});

test("queue includes old routines, excludes private work and fails on incomplete reads", async () => {
  const rows = [issue, { ...issue, id: "2", identifier: "T-2" }, { ...issue, id: "3", visibility: "private" },
    { ...issue, id: "4", title: "Excluded" }, { ...issue, id: "5", projectId: "private" }];
  const items = [{ issueId: "1", document: doc }, { issueId: "2", document: null }];
  const read = async <T>(path: string) => (path.endsWith("/agents") ? [coordinator] : path.endsWith("/projects")
    ? [] : path.includes("/issue-documents?") ? { items } : rows) as T;
  const result = await reviewQueue("company", read, ["excluded"]);
  assert.equal(result.total, 2);
  assert.equal(result.receipts.accepted, 1);
  assert.deepEqual(result.newest, ["T-2"]);
  items.pop();
  await assert.rejects(reviewQueue("company", read, ["excluded"]), /Incomplete/);
});

test("scheduled coordinator briefing is scoped to the current CEO and emits only fixed text and references", async () => {
  const calls: string[] = [];
  const read = async <T>(path: string) => {
    calls.push(path);
    return (path === "/agents/me" ? coordinator : path.endsWith("/agents") ? [coordinator] : path.endsWith("/projects")
      ? [] : path.includes("/issue-documents?") ? { items: [{ issueId: "1", document: null }] }
      : [issue, { ...issue, id: "2", identifier: "T-1 extra" }]) as T;
  };
  assert.equal(await coordinatorBrief("company", "other", read, [], true), undefined);
  assert.equal(await coordinatorBrief("other", "chief", read, [], true), undefined);
  assert.deepEqual(calls, ["/agents/me", "/agents/me"]);
  const brief = await coordinatorBrief("company", "chief", read, [], true);
  assert.deepEqual(brief?.newest, ["T-1"]);
  assert.equal(brief?.record.path, "/issues/{id}/documents/coordinator-review");
  assert.doesNotMatch(JSON.stringify(brief), /Line 1|Test passed/);
});
