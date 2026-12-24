// TVC: when both Claude accounts are capped, keep the company ON. Light agents move to free models (opencode via the
// local free router, scripts/tvc/free-router.py); heavy agents are held until Claude is back. Fallback agents carry
// TVC_FREE_TIER=1 and run with the light agents' own permissions (PRs/comments; they never merge or deploy).
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import { logger } from "../../middleware/logger.js";
import { createAgentLifecycle } from "../agent-lifecycle.js";
import { agentService } from "../agents.js";

export const FREE_TIER_HOLD = "tvc_free_tier";
const ROUTER = process.env.TVC_FREE_ROUTER_URL ?? "http://127.0.0.1:4010";
const STATE = () => process.env.TVC_FREE_TIER_STATE ?? path.join(homedir(), ".tvc", "free-tier.json");
const HISTORY = () => process.env.TVC_FREE_TIER_HISTORY ?? path.join(homedir(), ".tvc", "free-tier-history.json");
const DEFAULT_LIGHT = "Root,General,Revenue Lead,Apps Lead";

export interface FreeTierState { active: boolean; since?: string; moved: Record<string, Record<string, unknown>>; held: string[] }
const EMPTY: FreeTierState = { active: false, moved: {}, held: [] };

export const readFreeTier = async (): Promise<FreeTierState> =>
  readFile(STATE(), "utf8").then((t) => ({ ...EMPTY, ...JSON.parse(t) }), () => ({ ...EMPTY }));
const write = async (file: string, data: unknown) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 }); };

/** The router answers and has at least one provider key. Without it the old behaviour (pause) applies. */
export async function freeRouterHealthy(fetcher: typeof fetch = fetch): Promise<boolean> {
  if (process.env.TVC_FREE_FALLBACK === "off") return false;
  try {
    const r = await fetcher(`${ROUTER}/health`, { signal: AbortSignal.timeout(3000) });
    const j = (await r.json()) as { chains?: Record<string, string[]> };
    return Object.values(j.chains ?? {}).some((c) => c.length > 0);
  } catch { return false; }
}

/** The pinned OpenCode binary the runner will use exists for this CPU and starts. Else free agents would fail every run. */
export async function opencodeRunnable(): Promise<boolean> {
  const dir = ({ x64: "opencode-linux-x64-baseline", arm64: "opencode-linux-arm64" } as Record<string, string>)[process.arch];
  const plat = process.platform === "darwin" ? `opencode-darwin-${process.arch}` : process.platform === "linux" ? dir : undefined;
  if (!plat) return false;
  try {
    const req = createRequire(createRequire(import.meta.url).resolve("opencode-ai/package.json"));
    const bin = path.join(path.dirname(req.resolve(`${plat}/package.json`)), "bin", "opencode");
    await new Promise<void>((ok, no) => execFile(bin, ["--version"], { timeout: 10000 }, (e) => (e ? no(e) : ok())));
    return true;
  } catch { return false; }
}

/** Free tier can only replace a pause when both the router and OpenCode work. */
export const freeTierReady = async () => (await freeRunVerified()) && (await opencodeRunnable()) && (await freeRouterHealthy());

/** A real OpenCode run on the free router must have passed (marker written by it) before the tier may engage (owner 2026-12-23). */
export const freeRunVerified = async () =>
  process.env.TVC_FREE_TIER_VERIFIED === "1" ||
  readFile(process.env.TVC_FREE_TIER_VERIFIED_FILE ?? path.join(homedir(), ".tvc", "free-tier-verified.json"), "utf8").then(() => true, () => false);

export const isLight = (name: string, env = process.env) =>
  (env.TVC_FREE_LIGHT_AGENTS ?? DEFAULT_LIGHT).split(",").map((s) => s.trim().toLowerCase()).includes(name.toLowerCase());

/** adapterConfig of a light agent running on free models (opencode through the router). */
export function freeAdapterConfig(orig: Record<string, unknown>): Record<string, unknown> {
  const opencodeConfig = {
    $schema: "https://opencode.ai/config.json",
    provider: { tvcfree: { npm: "@ai-sdk/openai-compatible", name: "TVC free", options: { baseURL: `${ROUTER}/v1`, apiKey: "none" },
      models: { free: { name: "free" }, "free-fast": { name: "free-fast" } } } },
  };
  const env = { ...((orig.env as Record<string, unknown>) ?? {}) };
  delete env.CLAUDE_CODE_OAUTH_TOKEN; // never hand the Claude token to a free provider's run
  env.OPENCODE_CONFIG_CONTENT = { type: "plain", value: JSON.stringify(opencodeConfig) };
  env.TVC_FREE_TIER = { type: "plain", value: "1" };
  return { ...orig, provider: "opencode", model: "tvcfree/free-fast", opencodePermissionMode: "allow", env };
}

export async function engageFreeTier(db: Db, companyId: string): Promise<{ moved: string[]; held: string[] }> {
  const state = await readFreeTier();
  const svc = agentService(db);
  const lifecycle = createAgentLifecycle(db);
  const rows = await db.select().from(agents).where(eq(agents.companyId, companyId));
  const moved: string[] = [];
  const held: string[] = [];
  for (const a of rows) {
    if (a.status === "terminated" || a.status === "paused") continue;
    try {
      if (isLight(a.name)) {
        if (state.moved[a.id] || (a.adapterConfig as Record<string, unknown> | null)?.provider === "opencode") continue; // already moved: never overwrite the saved Claude config
        state.moved[a.id] = (a.adapterConfig ?? {}) as Record<string, unknown>;
        await svc.update(a.id, { adapterConfig: freeAdapterConfig(state.moved[a.id]) } as never);
        moved.push(a.name);
      } else {
        await lifecycle.pauseAgent(a.id, FREE_TIER_HOLD);
        if (!state.held.includes(a.id)) state.held.push(a.id);
        held.push(a.name);
      }
      state.active = true; await write(STATE(), state); // after each agent, so a crash cannot lose saved configs
    } catch (err) { logger.warn({ err, agent: a.name }, "tvc free tier could not move an agent"); }
  }
  state.active = true; state.since = new Date().toISOString();
  await write(STATE(), state);
  await appendHistory("on", { moved, held });
  return { moved, held };
}

export async function disengageFreeTier(db: Db): Promise<void> {
  const state = await readFreeTier();
  const svc = agentService(db);
  const lifecycle = createAgentLifecycle(db);
  for (const [id, cfg] of Object.entries(state.moved)) {
    await svc.update(id, { adapterConfig: cfg } as never).catch((err) => logger.warn({ err, id }, "tvc free tier could not restore an agent"));
  }
  for (const id of state.held) {
    const [a] = await db.select({ holds: agents.lifecycleHolds }).from(agents).where(eq(agents.id, id));
    if ((a?.holds ?? []).includes(FREE_TIER_HOLD)) await lifecycle.resumeAgent(id, FREE_TIER_HOLD).catch((err) => logger.warn({ err, id }, "tvc free tier could not resume an agent"));
  }
  await write(STATE(), { ...EMPTY });
  await appendHistory("off", {});
}

async function appendHistory(tier: "on" | "off", detail: Record<string, unknown>) {
  const h = await readFile(HISTORY(), "utf8").then((t) => JSON.parse(t) as unknown[], () => []);
  await write(HISTORY(), [...h, { at: new Date().toISOString(), tier, ...detail }]).catch(() => {});
}
