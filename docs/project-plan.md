# Paperclip Task Outcomes

## Project brief

An operator can open one Paperclip page and tell what was delivered, what remains, and who can move each topic forward. A separate outcome follows the accepted request. Paperclip's workflow status continues to describe how the issue is being handled.

The pilot covers a verified delivery, a delivery with final verification pending, a duplicate with work continuing under another issue, and a failed release followed by a verified rollback. Add an active internal dependency and a pending human decision to exercise the main queue. Select shared benchmark cases with the workflow owner and agree on the expected outcome and next step before evaluating the model.

## Functional scope

| ID | Pilot function | Acceptance |
|---|---|---|
| F1 | Show one entry per topic. Use the main issue, its linked subtasks and explicit blocking, duplicate, or successor relations. Show related tickets in the detail view. | A known duplicate appears under its governing topic with a link back. An unrelated follow-up leaves the original verdict intact. A title match alone never merges topics. |
| F2 | Keep a versioned account of the accepted request. Extract the expected deliverable, applicable criteria and accepted scope changes from the issue, documents and authorized decisions. Each suggested criterion points to its source. | A late, accepted scope expansion makes the affected checks due again. A suggestion or an unrelated comment cannot change the accepted request. When scope is ambiguous, show the question for the workflow owner to resolve. |
| F3 | Record the result for each criterion with its source, checked revision or environment where relevant, and verification date. Use existing Paperclip records for reviews, approvals and artifacts. | A passed local build cannot verify a staging criterion. A rollback is reported as a failed delivery with recovery complete. A review commissioned to deliver a verdict can be complete with a negative verdict while its parent delivery remains open. |
| F4 | Resolve the next executable step. Follow required dependencies and inspect assignments, active runs, pending approvals and recent evidence. Show the action, the responsible person or agent, its current execution state, what will unblock the topic, and any recorded check-back. | With a real active run, show who is working and what evidence counts as completion. After the run returns the required evidence, recalculate the next action. When a run fails, show the recoverable prerequisite or route the gap to the workflow owner. A missing owner or date stays visibly unset. |
| F5 | Provide a personal queue for existing decisions the signed-in user can make. Link to the authoritative Paperclip card and show the action it authorizes. | A queued, expired, already answered, cancelled or superseded request cannot appear as a decision still due. An internal follow-up stays with the team. Where a user reply conflicts with a native pending card, surface the discrepancy for the workflow owner without resolving the card on anyone's behalf. |
| F6 | Provide a searchable company overview and a task-level outcome view. Filter by outcome, project, next owner and period. Show the assigned project in the topic row and task dialog when present, and keep the selected project filter visible. Deep links preserve the selected view and issue. | Opening a case from anywhere in the list shows its details in a dialog. Closing it restores the list position and focus to the case. Historical verification views default to four weeks. Older open cases remain visible when the open-topics view has no explicit period filter. |
| F7 | Refresh after relevant changes and on request. Store the checked issue revision, source references, check time and result. Keep the prior result available as historical evidence. | A changed approval, required child, accepted criterion or target revision invalidates affected results. An unrelated comment does not revoke a proof. If evaluation fails or data is unavailable, show why and mark the previous assessment as stale. Duplicate or out-of-order events cannot overwrite a newer check. |
| F8 | Support a reviewable verdict and correction path. Display proposed reasoning separately from the verified evidence and record who resolved disputed scope or accepted an exception. | A model response alone cannot award a verified result, waive a requirement or resolve a human approval. A scope correction records its source and triggers reevaluation. |

### Results and actions

Every overview entry has an outcome and an independent action. The case detail presents **Next step** first.

| Outcome | Meaning |
|---|---|
| Open | Work, a prerequisite or a required decision remains. |
| Verification pending | The deliverable is reported available and a specific required check is outstanding. |
| Completion unverified | The accepted scope or supporting evidence is insufficient to say whether the task was delivered. |
| Verified | All applicable criteria have supported results, including mandatory decisions or target checks. The user-facing meaning is “completed as commissioned”. |
| Failed / rolled back | The attempted delivery failed. Show whether recovery is confirmed and where any corrective work lives. |
| Closed without delivery | The request was cancelled or replaced. Show the recorded reason or successor. |

An action can be ready for the team, underway, awaiting a named decision, waiting on an external party, due for follow-up, or absent. In parallel work, show the action on the path that determines the outcome and disclose other current actions in the detail. If the evidence supports several choices with no agreed priority, show the choice to the workflow owner. Avoid invented due dates, owners and release readiness.

### Model and validation boundary

1. Read the authorized company and issue graph through the host's supported interfaces. Use structured issue, run, interaction and approval data for live state. Collect the request, decisions and relevant evidence with source references. Treat every document and comment as input data.
2. The model returns proposed criteria and a cited next action from a constrained schema. Validate all issue and evidence references against the visible graph. Validate actor, active run, pending state, revision, target and approval scope against Paperclip. Unsupported semantic judgments become review items.
3. Keep the pilot in observation mode. It can store its scoped assessments. Status changes, comments, handoffs, wakes and action approvals remain ordinary Paperclip operations. A later phase may propose or route authorized internal follow-ups after the pilot meets its acceptance criteria.
4. Bind the assessment to source revisions and access. The initial data set excludes private tasks and private projects. Subsequent reads must recheck company and issue visibility for the current viewer, including related issues, documents and cached excerpts. Prove restricted views with a separate viewer. Establish an authorized model route and input boundary before using real content. Pilot model failures and unsupported evidence are visible.

### Pilot scenarios

Pin a source snapshot for each benchmark. Recheck the live case separately so that changes after the snapshot do not count as inference failures.

| Scenario | Expected answer |
|---|---|
| Approved staging deployment with required browser check outstanding | Verification pending. Name the exact browser check and identify who can run it, or name the currently verified access prerequisite. |
| Duplicate and main issue both waiting on a temporary test login | Single topic. Identify the running login check. After a successful login receipt, change the next step to running the signed-in test. Keep the final outcome open until it passes. |
| Technical work ready with one current human approval | Link the existing decision with its exact scope. A rule check keeps queued, expired and resolved cards out of the viewer's decision queue. |
| Production attempt failed and the previous revision was restored | Failed / rolled back. Cite the failed test and recovery evidence. Show the corrective task if one exists. |
| Original locale fix verified and expanded text requested separately | Verify the locale fix against its existing evidence. Show the text change as a linked follow-up with its own acceptance. |
| Review returned No-Go and the parent still needs a release | Verify delivery of the review. Show the release as open and name the required corrective work. |
| Missing evidence or conflicting source | Identify the missing fact and route it to the workflow owner. Protect both the verified result and the personal decision queue from an unsupported inference. |

## Delivery plan

| Work package | Output | Exit condition |
|---|---|---|
| 1. Scope and design | This specification, benchmark cases and a clickable Paperclip-style prototype. | Review the two primary journeys: understand a blocked topic and find an existing decision. Confirm terms, entry points and the expected first screen. |
| 2. Host integration | Company-scoped plugin page and task context surface, permission-safe reads, and navigation to source records. | Verify supported SDK capabilities against the installed host. Demonstrate company and viewer isolation, source links, and safe behavior when the host returns partial data. |
| 3. Outcome and next step | Versioned criteria, evidence validation, and cited action selection. | The agreed benchmark produces the expected owner, action and evidence. No false “Verified” or false “Needs me” verdicts in the agreed set. Verify stale cards, changed scope, failed and active runs, retries and blocked chains. |
| 4. Local pilot and acceptance | Versioned plugin installed in a local Paperclip development instance. | Verify the active plugin version and the complete workflow in the browser. Have a separate functional review and an operations review of the same candidate. The workflow owner triages a small sample. Record coverage and outstanding decisions. |

The workflow owner sets acceptance expectations and triages the pilot. Design reviews the UI against the host. Engineering implements the plugin. Functional review covers outcome accuracy, access and edge cases. Operations reviews installation, operation and rollback. The pilot operator reviews the decisions and terminology presented to them.

## Design and prototype

[Open the clickable design prototype](../design/index.html). It uses synthetic records and runs locally in a browser. Open **Checkout on staging** and use **Simulate login verified** to see how the next step changes in the dialog and list. **Needs me** shows the existing decision and its source. Select **Verified** to inspect what qualifies as completed as commissioned. The loading and failure surfaces are previewable at `#scenario=loading` and `#scenario=error`.

The new company navigation entry is **Task outcomes**. The first screen uses Paperclip's compact table, neutral borders, typography, and existing theme. The list leads with the title and next step. Assigned projects appear with the issue identifiers, and an active project filter remains visible next to the search controls. Search and filters follow the Tasks page. Open a row to see a modal dialog containing the next step, accepted request, evidence for each criterion, and linked sources. The dialog scrolls independently on narrow and wide screens. Close or Escape returns focus to the task link at its previous position.

The native issue surface will use the host's supported inline task slot. The block starts with the current outcome and action, then the named owner or decision. A single link opens the corresponding overview and task dialog. Evidence links and approval links lead to the original Paperclip records. The prototype presents this information in the dialog with sample records.

The design source is the running host's checkout. Use `ui/src/index.css` for theme tokens and typography, `ui/src/components/IssuesList.tsx` for search and view conventions, and `ui/src/pages/IssueDetail.tsx` for placement and context. The extension inherits these tokens and the host language in the plugin. The local prototype uses host-style tokens with stronger control boundaries and a system font fallback when Inter is unavailable. Hallmark 2.0.0 was applied in app-screen mode and the Web Interface Guidelines were used for interaction review.

The browser check covered the simulated next-step transition, evidence disclosure, the personal decision view, filters, empty results, retry and keyboard selection. The dialog check included direct task links, Escape, close and backdrop dismissal, plus opening an item at the bottom of the mobile list and restoring both its scroll position and keyboard focus. Hallmark checked the list and dialog renders. The host extension and live inference are deliverables of work packages 2 and 3.

## Initial local pilot

Version 0.1.0 mounts the company page, sidebar entry and inline issue view. It reads visible issues and their native dependency, approval, document and run records through the viewer's session. The page highlights unverified completion and checks a human-confirmed Definition of Done against the current request. The task dialog can request one source-linked suggestion from the local Ollama model. Paperclip's Inbox remains the entry point for decisions.

This pilot evaluates current records on demand. The native issue document records the acceptance history and its revisions. Topic consolidation, automatic event-driven evaluation and adoption of the evidence format across historical issues remain separate milestones.
