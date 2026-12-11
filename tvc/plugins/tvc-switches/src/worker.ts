import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";

// All switch logic lives in the tvc CLI (scripts/tvc/tvc); this widget only calls it.
const TVC = process.env.TVC_BIN ?? `${homedir()}/.local/bin/tvc`;
const USAGE = process.env.TVC_USAGE_STATE ?? `${homedir()}/.tvc/claude-usage.json`;
const tvc = async (...args: string[]) => (await promisify(execFile)(TVC, args, { timeout: 120_000 })).stdout.trim();

const plugin = definePlugin({
  async setup(ctx) {
    ctx.data.register("status", async () => {
      const [company, content] = await Promise.all([tvc("company", "status"), tvc("content", "status")]);
      const usage = await readFile(USAGE, "utf8").then(JSON.parse).catch(() => null);
      return { company, content, usage };
    });
    ctx.actions.register("set", async ({ target, to }) => {
      if (target !== "company" && target !== "content") throw new Error("target must be company or content");
      if (to !== "on" && to !== "off") throw new Error("to must be on or off");
      return { result: await tvc(target, to) };
    });
  },
  async onHealth() {
    return { status: "ok" };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
