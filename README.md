# Paperclip Task Outcomes

A standalone Paperclip plugin project for showing what each topic delivered, what remains, and who can take the next step. A verified outcome is tied to the accepted request and supporting evidence. The decision queue links to existing Paperclip approvals.

## Project status

The [project plan](docs/project-plan.md) defines the requirements, acceptance criteria, and milestones. The current deliverable is an [interactive design prototype](design/index.html) with synthetic tasks. The installable plugin and its Paperclip integration are upcoming milestones.

## Preview

Open `design/index.html` in a browser. Alternatively, serve the design directory locally from the repository root.

```sh
python -m http.server 4187 --bind 127.0.0.1 --directory design
```

Open **Checkout on staging**, then use **Simulate login verified** to advance the next step in the dialog and list. Projects appear next to task IDs when assigned. **Needs me** shows the sample approval and the record it came from. The preview runs entirely in the browser.
