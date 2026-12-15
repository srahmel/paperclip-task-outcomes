import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";
import pkg from "../package.json" with { type: "json" };

export const PLUGIN_ID = "srahmel.task-outcomes";
export const ROUTE = "/task-outcomes";

const manifest: PaperclipPluginManifestV1 = {
  id: PLUGIN_ID,
  apiVersion: 1,
  version: pkg.version,
  displayName: "Task Outcomes",
  description: "Check deliveries and review prioritized blockers, pending evidence and next actions.",
  author: "srahmel",
  categories: ["ui"],
  capabilities: ["ui.page.register", "ui.sidebar.register", "ui.detailTab.register", "ui.action.register", "plugin.state.read", "plugin.state.write"],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  instanceConfigSchema: {
    type: "object",
    properties: {
      localModel: {
        type: "string",
        title: "Local Ollama model",
        description: "Model installed on this Paperclip host. Leave blank to disable AI suggestions.",
        default: "",
      },
    },
    additionalProperties: false,
  },
  ui: {
    slots: [
      { type: "page", id: "outcomes", displayName: "Task Outcomes", routePath: "task-outcomes", exportName: "OutcomesPage" },
      { type: "sidebar", id: "outcomes-link", displayName: "Task Outcomes", exportName: "OutcomesSidebar" },
      { type: "appShellOverlay", id: "coordinator-outcomes-link", displayName: "Task Outcomes", exportName: "CoordinatorOutcomesLink" },
      { type: "taskDetailView", id: "task-outcome", displayName: "Task Outcome", entityTypes: ["issue"], exportName: "IssueOutcome" },
    ],
  },
};

export default manifest;
