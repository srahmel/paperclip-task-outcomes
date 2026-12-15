import { build } from "esbuild";
import { createPluginBundlerPresets } from "@paperclipai/plugin-sdk/bundlers";

const { esbuild } = createPluginBundlerPresets({ uiEntry: "src/ui.tsx" });
await Promise.all([
  build(esbuild.manifest),
  build(esbuild.worker),
  build({ entryPoints: ["src/briefing-cli.ts"], bundle: true, platform: "node", format: "esm", outfile: "dist/blockers.mjs" }),
  build({ ...esbuild.ui, entryNames: "index", loader: { ".css": "text" } }),
]);
