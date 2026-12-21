// TVC: every 5 min, probe both Claude accounts of each company that has them and apply decide().
import { access, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { companies, type Db } from "@paperclipai/db";
import { logger } from "../../middleware/logger.js";
import { companyService } from "../companies.js";
import { secretService } from "../secrets.js";
import { CLAUDE_ACCOUNT_SECRET, CLAUDE_ACTIVE_TOKEN, getActiveClaudeAccount, setActiveClaudeToken } from "./active-claude-token.js";
import { CLAUDE_ACCOUNTS, GOVERNOR_PAUSE_REASON, decide, readGovernorThresholds, type AccountUsage, type ClaudeAccount } from "./claude-usage-governor.js";
import { recordAccountSwitch } from "./token-budget-loop.js";
import { releaseProviderLimitWaits } from "../heartbeat/provider-limit-wait.js";
import { probeClaudeUsage } from "./claude-usage-probe.js";
import { disengageFreeTier, engageFreeTier, freeRouterHealthy, readFreeTier } from "./free-tier.js";

const TICK_MS = 5 * 60_000;
/** Numbers only (no token values), read by `tvc status` and the switches widget. */
const STATE_FILE = process.env.TVC_USAGE_STATE ?? path.join(homedir(), ".tvc", "claude-usage.json");
/** Written by `tvc company on`, removed by `tvc company off`: while it exists the caps never pause the company. */
const OVERRIDE_FILE = process.env.TVC_USAGE_OVERRIDE ?? path.join(homedir(), ".tvc", "usage-override");

export async function runUsageGovernorTick(db: Db, probe = probeClaudeUsage): Promise<void> {
  const secrets = secretService(db);
  const thresholds = readGovernorThresholds();
  const ownerOverride = await access(OVERRIDE_FILE).then(() => true, () => false);
  const snapshot: Record<string, unknown> = { at: new Date().toISOString(), thresholds, companies: {} };
  const rows = await db
    .select({ id: companies.id, status: companies.status, pauseReason: companies.pauseReason })
    .from(companies)
    .where(inArray(companies.status, ["active", "paused"]));
  for (const company of rows) {
    try {
      if (!(await secrets.getByName(company.id, CLAUDE_ACTIVE_TOKEN))) continue;
      const usage = {} as Record<ClaudeAccount, AccountUsage>;
      for (const account of CLAUDE_ACCOUNTS) {
        const secret = await secrets.getByName(company.id, CLAUDE_ACCOUNT_SECRET[account]);
        usage[account] = secret
          ? await probe(await secrets.resolveSecretValue(company.id, secret.id, "latest"))
          : { h5: null, d7: null };
      }
      const active = (await getActiveClaudeAccount(secrets, company.id)) ?? "personal";
      const freeTier = (await readFreeTier()).active;
      const freeFallback = freeTier || (await freeRouterHealthy());
      const decision = decide({ usage, active, companyStatus: company.status, pauseReason: company.pauseReason, thresholds, ownerOverride, freeFallback, freeTier });
      if (decision.switchTo) {
        await setActiveClaudeToken(secrets, company.id, decision.switchTo); await recordAccountSwitch(decision.switchTo);
        await releaseProviderLimitWaits(db, { companyId: company.id, reason: "ai_connection_changed" });
      }
      else await recordAccountSwitch(active); // seeds the history on first run
      if (decision.freeTier === "on") { const r = await engageFreeTier(db, company.id); logger.info({ companyId: company.id, ...r }, "tvc free tier on"); }
      else if (decision.freeTier === "off") { await disengageFreeTier(db); logger.info({ companyId: company.id }, "tvc free tier off"); }
      // The probes take seconds: if the owner pressed Off/On meanwhile, their choice wins over this tick.
      const [current] = decision.pause || decision.resume
        ? await db.select({ status: companies.status, pauseReason: companies.pauseReason }).from(companies).where(eq(companies.id, company.id))
        : [company];
      if (current?.status !== company.status || current?.pauseReason !== company.pauseReason) {
        logger.info({ companyId: company.id }, "tvc usage governor skipped: company state changed during the tick");
      } else if (decision.pause) {
        await companyService(db).update(company.id, { status: "paused", pauseReason: GOVERNOR_PAUSE_REASON, pausedAt: new Date() });
      } else if (decision.resume) {
        await companyService(db).update(company.id, { status: "active", pauseReason: null, pausedAt: null });
      }
      (snapshot.companies as Record<string, unknown>)[company.id] = { usage, active: decision.switchTo ?? active, decision, ownerOverride, freeTier: decision.freeTier ? decision.freeTier === "on" : freeTier };
      if (Object.keys(decision).length) logger.info({ companyId: company.id, usage, active, decision }, "tvc usage governor acted");
    } catch (err) {
      logger.warn({ err, companyId: company.id }, "tvc usage governor tick failed");
    }
  }
  await mkdir(path.dirname(STATE_FILE), { recursive: true }).then(() => writeFile(STATE_FILE, JSON.stringify(snapshot, null, 2)))
    .catch((err) => logger.warn({ err }, "tvc usage governor could not write its state file"));
}

export function startUsageGovernor(db: Db): () => void {
  if (process.env.TVC_USAGE_GOVERNOR === "off") return () => {};
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runUsageGovernorTick(db); } finally { running = false; }
  };
  const first = setTimeout(() => void tick(), 60_000);
  const timer = setInterval(() => void tick(), TICK_MS);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
