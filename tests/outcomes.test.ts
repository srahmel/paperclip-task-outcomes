import { strict as assert } from "node:assert";
import { test } from "node:test";
import { assess, suggestionSources, type Details, type Issue } from "../src/outcomes.ts";

const issue: Issue = {
  id: "issue", companyId: "company", identifier: "DEMO-1", title: "Verify the staging release",
  description: "Deploy the checkout fix to staging and test payment.", status: "done",
  projectId: "staging", parentId: null, createdByUserId: "requester", updatedAt: "2026-01-01T10:00:00Z",
};
const details: Details = {
  issue, children: [], approvals: [], comments: [], runs: [],
  document: {
    key: "definition-of-done", issueId: issue.id, updatedByUserId: "requester",
    updatedByAgentId: null, updatedAt: "2026-01-01T10:00:00Z",
    body: JSON.stringify({
      version: 1, title: issue.title, scope: issue.description,
      criteria: [{ title: "Staging checkout completed", result: "passed", evidence: "Staging check at revision abc123." }],
    }),
  },
};

test("Done is unverified until the task owner records evidence against the current request", () => {
  assert.equal(assess(issue).outcome, "unverified");
  assert.equal(assess(issue, details).outcome, "verified");
  assert.equal(assess({ ...issue, description: "Also verify refunds." }, details).outcome, "unverified");
  assert.equal(assess(issue, { ...details, document: { ...details.document!, updatedByAgentId: "agent" } }).outcome, "unverified");
  assert.equal(assess(issue, { ...details, document: { ...details.document!, updatedByUserId: "other-user" } }).outcome, "unverified");
});

test("An open dependency takes precedence over a recorded pass and a pending decision", () => {
  const blocker = { id: "dependency", identifier: "DEMO-2", title: "Restore login", status: "blocked", assigneeAgentId: "tester" };
  const approvals = [{ id: "decision", status: "pending" }];
  const withBlocker = assess({ ...issue, blockedBy: [blocker] }, { ...details, approvals });
  assert.equal(withBlocker.outcome, "unverified");
  assert.deepEqual(withBlocker.next, { key: "dependency", related: blocker, owner: blocker });
  assert.equal(assess(issue, { ...details, approvals }).next.approval?.id, "decision");
});

test("An active run, open child, or recorded failed delivery cannot be verified", () => {
  assert.equal(assess(issue, { ...details, runs: [{ id: "run", status: "running" }] }).next.key, "running");
  assert.equal(assess(issue, { ...details, children: [{ ...issue, id: "child", status: "todo" }] }).next.key, "child");
  const failure = { ...details.document!, body: details.document!.body.replace('"passed"', '"failed"') };
  assert.equal(assess(issue, { ...details, document: failure }).outcome, "failed");
});

test("AI source references are bounded and omit deleted comments", () => {
  const comments = Array.from({ length: 10 }, (_, index) => ({
    id: String(index), body: "A".repeat(1000), createdAt: new Date(2026, 0, index + 1).toISOString(),
    deletedAt: index === 9 ? new Date().toISOString() : null,
  }));
  const sources = suggestionSources({ ...details, comments });
  assert.equal(sources.filter(({ id }) => id.startsWith("comment-")).length, 5);
  assert.equal(sources.at(0)?.id, "request");
  assert.equal(sources.find(({ id }) => id === "comment-1")?.text.length, 900);
  assert.equal(sources.find(({ id }) => id === "comment-1")?.path, "/issues/DEMO-1#comment-8");
});
