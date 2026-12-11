import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const manifest: PaperclipPluginManifestV1 = {
  id: "tvc-switches",
  apiVersion: 1,
  version: "0.1.0",
  displayName: "TVC switches",
  description: "Company and Content on/off, and both Claude accounts' 5 h / 7 d usage.",
  author: "TVC",
  categories: ["ui"],
  capabilities: ["ui.sidebar.register", "ui.dashboardWidget.register"],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  ui: {
    slots: [
      { type: "sidebarPanel", id: "tvc-switches", displayName: "TVC switches", exportName: "SwitchesPanel" },
      { type: "dashboardWidget", id: "tvc-switches-widget", displayName: "TVC switches", exportName: "SwitchesPanel" },
    ],
  },
};

export default manifest;
