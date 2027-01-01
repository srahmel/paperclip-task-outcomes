# Paperclip Task Outcomes

A standalone Paperclip plugin that shows what a task delivered, which evidence is missing, and what can happen next. Open **Task Outcomes** in the company sidebar or use the outcome panel on an issue. The overview keeps the project visible and opens task details in a dialog.

## Install

Use Paperclip v2026.1202.0 and Node.js 24.11 or later. Run `pnpm install --frozen-lockfile` and `pnpm build` in this repository. Open **Instance Settings → Plugins** as an instance administrator and install from the absolute path to this package on the Paperclip host.

The plugin reads Paperclip through the signed-in viewer's existing access. It links to the original tasks, dependencies, comments and approvals. The host's Inbox handles decisions.

## Blockers

Open **Task Outcomes → Blockers** to review work that may need intervention. Select a reason or project, or search for a task number. Expand the findings for source links and open the task title for the existing decision dialog. Refresh reruns the checks. The review works without Ollama.

The scanner groups visible open parents, children and dependencies, including a dependency marked as covered whose last step is a user assignment. It ranks groups by task priority, then by the strongest finding and age. It checks active assignments, reviews, blocked work and completed tasks with a recorded Definition of Done updated on a task in the last seven days. It excludes private tasks and projects, hidden tasks, chats, uncommitted backlog and routine executions.

- A person's open task that holds up other work and shows no activity for one weekday is listed as **Waiting on a person**. It ranks above scope and evidence checks, because Paperclip treats a dependency assigned to a person as covered and shows no Inbox card for it.
- For agent-assigned open work, the scanner reads the latest runs. Two consecutive runs without success, or one run that failed with `configuration_incomplete`, are listed as **Execution keeps failing**, even while a retry runs. An unreadable run history omits only this check.
- An internal question idle for one weekday prompts a delivery check. A blocked review with an active reviewer recovery prompts a handoff check even after successful runs. These checks do not answer questions, restart reviewers or bypass decisions.
- The scanner checks the company roster for paused assignees and flags agent-addressed questions or confirmations that only a human can resolve. A pending human review holding up another task calls for the assigned person's verdict. A comment cannot advance that stage.
- Two linked retries after a review wait with a dismissed pending question prompt a check of the actual prerequisite. Dismissal alone cannot satisfy a pending decision for closure or reopening. A cancelled start for the recorded unblock owner prompts coordination on the original issue. The scan never changes assignments or sends wakes.
- Two distinct successful runs with identical idle reports from the current assignee prompt a check for a missing handoff. An explicit workspace error and a missing project or source prompt a configuration check, even when an unrelated decision is pending. The scanner never selects a repository or authorizes a release.
- A scheduled follow-up takes precedence over the default two-weekday inactivity check. Active runs, queue entries and protected decisions suppress duplicate follow-up on that branch.
- The scanner checks owner-recorded criteria for failed or missing results, including closed tasks with pending checks. English and German wording about deferred work, access errors and optional requests in the latest five comments provides review hints. Matching deployment or revision references can point to existing evidence.
- A finding requests verification. It cannot establish that an account has access, certify a delivery, grant an approval or act on a task. Always follow the source links. Incomplete reads are marked as partial.

### Coordinator routine

The briefing separates paused assignments and human review stages in `waits`. Cancelled ancestors exclude work from the coordinator's action list and receipt backlog. The `stoppedChildren` list names open residual tasks for administrative reconciliation only. Missing, inaccessible or circular ancestry blocks automated resumption. A recent local permission denial alongside a provider consent request prompts an internal check.

The CEO briefing selects up to three oldest unchecked completions as `completionReview.reviewFirst`. Review the original results, record each decision and append the returned `--verify-batch=...` argument to the regular command. This read-only check validates scope, recorded completion, coordinator authorship, current ancestry and freshness. A missing receipt returns exit code 2. A verified receipt may still request evidence or rework. It does not certify a delivery.

An existing Paperclip routine can run `node /absolute/path/to/dist/blockers.mjs` with its assigned `PAPERCLIP_API_URL`, `PAPERCLIP_COMPANY_ID` and `PAPERCLIP_API_KEY`. Use the host's runtime environment. Never supply credentials on the command line. The command accepts HTTPS and loopback HTTP. Use `--de` for German and repeat `--exclude=text` to skip matches in issue identifiers, project names and IDs, titles and available descriptions. For open-task triage the scanner recognizes specific German and English instructions that explicitly exclude the term from scope. Any other mention still excludes the task. This exception does not apply to closure or reopening. Exclusions only narrow the review and never replace host permissions.

The command returns up to three prioritized cases, compact references for the remaining cases in `carryForward` and a separate list of recent agent completions. It omits free-form task text. Exit codes are 0 for success, 2 for incomplete data and 1 for failure. A partial result needs manual verification against the normal queue. The coordinator can reconcile these checks on existing work without a second schedule. The scanner uses GET requests only and creates no messages, tasks or approvals.

The CLI checks visible agent completions from the last seven days, including those without a structured Definition of Done. Each entry contains the task reference, completion time and criteria state. Compare these with the last review receipt. A missing or invalid document requires checking the original request and evidence. A pending result calls for verification. A failed result calls for correction. A recorded pass reflects the owner's criteria only. Preserve independent reviews and approvals. A recent promise to report back can also trigger a verification hint after 15 minutes without a continuation. Never infer authorization from a hint.

An internal respondent's failed run prompts an earlier check after 15 minutes. A later successful run by the task owner does not prove that the respondent answered.

### Closing verified work

The coordinator with the CEO role reviews idle tasks from `openReviews` against the request and actual results. Pipe a brief verification note into `node dist/blockers.mjs --close=TASK-1 --updated-at=<updatedAt from the review>` using UTF-8. For external work, verify the existing decision and external receipt independently. Add `--receipt-comment=<UUID>` to link the specialist's receipt on that task. The CLI checks the reference and authorship. The coordinator must verify the contents. A task title mentioning a send, payment or release can require this extra reference. The command uses the agent's existing permissions and records evidence on the original issue. Only `closed` confirms a read-back of Done. The coordinator cannot sign a human review or overwrite owner criteria.

The assigned human owner can use **Close as done** to confirm delivery. Company owners can close other eligible tasks with their own evidence while preserving the original owner's criteria. The action rechecks current work and decisions before submission.

### Returning confirmed gaps

The coordinator can explicitly use `node dist/blockers.mjs --resume=TASK-1 --revision=<failedRevision>` within an assigned agent run. This requires the original run's agent ID, run ID and API access. When there is no document, first compare the original scope, decisions and actual delivery. Only if the latest specialist completion note demonstrates a definite gap, use `--confirmed-gap-comment=<note UUID> --completed-at=<scan timestamp>` in place of the revision. Ask for clarification when acceptance is unclear. Never infer failure from a missing document.

The command rechecks the task, actor, specialist, approvals, outstanding decisions and source evidence. It submits a single reopen and resume comment on the existing task with the agent's own permissions. The host enforces authorization. A confirmed start requires a new running attempt from the assigned agent. Check the original history after any uncertain result. Never replay a comment automatically. Recheck the actual delivery separately.

## Coordinator decisions

The current company's CEO can record a separate decision on a completed task in the issue document `coordinator-review`. The JSON body contains version 1, the exact title, scope (full description or an empty string), completedAt, decision (accepted, rework or evidence) and a nonempty reason with a reference or next action. Use the current base revision for corrections. Recheck the task after saving. Only the server-attributed coordinator's document for this completion counts. A changed scope or completion invalidates the decision. Personal criteria, active work, outstanding approvals and required reviews retain precedence.

The regular command adds `completionReview` automatically for an authenticated CEO agent run. This includes the oldest and newest outstanding receipts, internal follow-up references and the recording format. A failed queue read marks the report partial and preserves the other findings.

Run `node dist/blockers.mjs --review-queue --exclude=Example` under the coordinator's own identity for an all-time receipt index. It includes completed routine executions. This mode excludes private work and matches exclusions against project names, project IDs, identifiers and titles. Description matches are flagged separately in `checkScope` because shared instructions may mention excluded entities. Check the original scope before reading evidence or acting. Counts reflect recorded decisions. The overview checks the full request and current dependencies separately. The command only reads data and never grants acceptance.

## Definition of Done

A workflow status of **Done** starts as **Awaiting review**. For structured acceptance, the responsible user or, when there is no responsible user, the original human requester creates a task document with the key `definition-of-done`. They confirm each criterion and record the evidence they checked. The document may contain plain JSON or a fenced JSON block.

```json
{
  "version": 1,
  "title": "Verify the staging release",
  "scope": "Deploy the checkout fix to staging and test payment.",
  "criteria": [
    {
      "title": "Staging checkout completed",
      "result": "passed",
      "evidence": "Payment test passed on staging at revision abc123. See the release check in the task comments."
    }
  ]
}
```

Copy the current issue title and full description into `title` and `scope`. Use an empty string for a task with no description. Each criterion supports `passed`, `pending` or `failed`. Passed and failed criteria require evidence. The evidence records the human's confirmation. A changed request, active run, unresolved linked work, or pending required approval keeps the issue out of **Completed as commissioned**. Reopen or refresh the view to read current records.

## Local suggestions

Set **Local Ollama model** in the plugin configuration to an installed model such as `gpt-oss:20b`. Paperclip and Ollama must run on the same host. Leave the setting empty to disable suggestions. On request, the worker sends the selected task's bounded sources to Ollama on loopback. Suggestions cite Paperclip sources and are advisory.

The worker stores one suggestion per task in plugin state, keyed by a fingerprint of the model, language and sources. Opening a task whose sources are unchanged shows the stored suggestion without calling the model. The overview shows stored suggestions under the next step and marks them as outdated once the task has new activity. Use the refresh button on a row, **Regenerate suggestion** in the task dialog, or **Refresh AI suggestions** for every listed open task. Requests run one at a time on the host. A stored suggestion is returned only to a viewer who can read the task.

## Overview and decisions

The overview loads tasks page by page from Paperclip, newest activity first. For each page it reads the assignment of terminal blockers and the latest runs of agent-assigned open tasks. A dependency assigned to you reads **Waiting on you**. Repeated unsuccessful runs replace the wait for the active run. Search, project, period and outcome narrow the server query. **Last 4 weeks** keeps every open task and adds tasks closed in that period. Definitions of Done are checked in the background for the loaded page, so outcome badges can refine after the rows appear.

The task dialog offers three decisions through the viewer's own Paperclip access:

- **Confirm completion**: the task owner records what they checked. The plugin completes the Definition of Done with that evidence and sets the task to Done. Open dependencies, decisions, runs or a failed criterion block this.
- **Send next step to the task**: posts the AI suggestion or the rule-based next step as an editable comment.
- **Cancel task**: sets the task to Cancelled with an optional reason as a comment.

## Preview

Open `design/index.html` in a browser. Alternatively, serve the design directory locally from the repository root.

```sh
python -m http.server 4187 --bind 127.0.0.1 --directory design
```

Open **Checkout on staging**, then use **Simulate login verified** to advance the next step in the dialog and list. Projects appear next to task IDs when assigned. **Needs me** shows the sample approval and the record it came from. The preview runs entirely in the browser.

The [project plan](docs/project-plan.md) records the broader workflow and acceptance cases.
