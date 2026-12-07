# Paperclip Task Outcomes

A standalone Paperclip plugin that shows what a task delivered, which evidence is missing, and what can happen next. Open **Task Outcomes** in the workspace header (**Outcomes** on a phone), in the Classic company sidebar, or from the outcome panel on an issue. The overview keeps the project visible and opens task details in a dialog.

## Install

Use Paperclip v2026.1202.0 and Node.js 24.11 or later. Run `pnpm install --frozen-lockfile` and `pnpm build` in this repository. Open **Instance Settings → Plugins** as an instance administrator and install from the absolute path to this package on the Paperclip host.

The plugin reads Paperclip through the signed-in viewer's existing access. It links to the original tasks, dependencies, comments and approvals. The host's Inbox handles decisions.

## Definition of Done

A workflow status of **Done** starts as **Completion unverified**. For structured acceptance, the responsible user or, when there is no responsible user, the original human requester creates a task document with the key `definition-of-done`. They confirm each criterion and record the evidence they checked. The document may contain plain JSON or a fenced JSON block.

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

Set **Local Ollama model** in the plugin configuration to an installed model such as `gpt-oss:20b`. Paperclip and Ollama must run on the same host. Leave the setting empty to disable suggestions. On request, the worker sends the selected task's bounded sources to Ollama on loopback. Suggestions cite Paperclip sources and are advisory. Each evaluation happens on demand and is held in the current view.

## Preview

Open `design/index.html` in a browser. Alternatively, serve the design directory locally from the repository root.

```sh
python -m http.server 4187 --bind 127.0.0.1 --directory design
```

Open **Checkout on staging**, then use **Simulate login verified** to advance the next step in the dialog and list. Projects appear next to task IDs when assigned. **Needs me** shows the sample approval and the record it came from. The preview runs entirely in the browser.

The [project plan](docs/project-plan.md) records the broader workflow and acceptance cases.
