// TVC: every 5 min, total this week's tokens per agent / ticket / Claude account from cost_events, write the
// snapshot `tvc status` and the /admin tracker read, warn at 80 %, and hold an agent's non-urgent work at 100 %.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { agents, companies, costEvents, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { logger } from "../../middleware/logger.js";
import { createAgentLifecycle } from "../agent-lifecycle.js";
import { issueService } from "../issues.js";
import {
  DEFAULT_BUDGETS, TOKEN_BUDGET_HOLD, buildReport, normalizeBudgets, planBudgetActions, weekStart,
  type AccountSwitch, type BudgetAction, type BudgetConfig, type BudgetState, type UsageRow,
} from "./token-usage.js";

const TICK_MS = 5 * 60_000;
const dir = () => process.env.TVC_HOME ?? path.join(homedir(), ".tvc");
export const USAGE_FILE = () => process.env.TVC_TOKEN_USAGE ?? path.join(dir(), "token-usage.json");
const BUDGET_FILE = () => process.env.TVC_TOKEN_BUDGETS ?? path.join(dir(), "token-budgets.json");
const STATE_FILE = () => path.join(dir(), "token-budget-state.json");
const HISTORY_FILE = () => process.env.TVC_ACCOUNT_HISTORY ?? path.join(dir(), "claude-account-history.json");

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return fallback; }
}
async function writeJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2));
}

/** Called whenever the active Claude account changes (governor tick or owner switch). */
export async function recordAccountSwitch(account: "personal" | "team", at = new Date()): Promise<void> {
  try {
    const history = await readJson<AccountSwitch[]>(HISTORY_FILE(), []);
    if (history.at(-1)?.account === account) return;
    await writeJson(HISTORY_FILE(), [...history, { at: at.toISOString(), account }]);
  } catch (err) { logger.warn({ err }, "tvc could not record the Claude account switch"); }
}

export interface BudgetActuators {
  comment(issueId: string, body: string): Promise<void>;
  pauseAgent(agentId: string): Promise<void>;
  resumeAgent(agentId: string): Promise<void>;
}

const fmt = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`;

export async function applyBudgetActions(actions: BudgetAction[], act: BudgetActuators, issueIdOf: (a: BudgetAction) => string | undefined): Promise<void> {
  for (const a of actions) {
    try {
      if (a.type === "pause") await act.pauseAgent(a.agentId);
      else if (a.type === "resume") await act.resumeAgent(a.agentId);
      else {
        const issueId = issueIdOf(a);
        if (!issueId) continue;
        const what = a.scope === "issue" ? "This ticket has" : `Agent ${a.label} has`;
        await act.comment(issueId, a.type === "warn"
          ? `Token budget warning: ${what} used ${fmt(a.used)} of its ${fmt(a.limit)} weekly token budget (80%+). Raise it in ~/.tvc/token-budgets.json if the work needs it.`
          : `Token budget reached: ${what} used ${fmt(a.used)} of its ${fmt(a.limit)} weekly token budget. Non-urgent work for ${a.scope === "issue" ? "the assignee" : "this agent"} is held until Monday 00:00 UTC or until the board raises the budget.`);
      }
    } catch (err) { logger.warn({ err, action: a }, "tvc token budget action failed"); }
  }
}

export async function loadUsageRows(db: Db, companyId: string, since: Date): Promise<UsageRow[]> {
  const rows = await db
    .select({
      agentId: costEvents.agentId, agentName: agents.name, issueId: costEvents.issueId, issueIdentifier: issues.identifier,
      issuePriority: issues.priority, issueAssigneeId: issues.assigneeAgentId, issueStatus: issues.status, model: costEvents.model, occurredAt: costEvents.occurredAt, startedAt: heartbeatRuns.startedAt,
      inputTokens: costEvents.inputTokens, cachedInputTokens: costEvents.cachedInputTokens, outputTokens: costEvents.outputTokens,
      usage: costEvents.reportedUsageJson,
    })
    .from(costEvents)
    .leftJoin(agents, eq(agents.id, costEvents.agentId))
    .leftJoin(issues, eq(issues.id, costEvents.issueId))
    .leftJoin(heartbeatRuns, eq(heartbeatRuns.id, costEvents.heartbeatRunId))
    .where(and(eq(costEvents.companyId, companyId), gte(costEvents.occurredAt, since)));
  return rows.map(r => {
    const u = (r.usage ?? {}) as Record<string, unknown>;
    const w = u.cacheWriteTokens ?? u.cacheCreationInputTokens;
    return {
      agentId: r.agentId, agentName: r.agentName, issueId: r.issueId, issueIdentifier: r.issueIdentifier, issuePriority: r.issuePriority, issueAssigneeId: r.issueAssigneeId, issueStatus: r.issueStatus,
      model: r.model, at: r.startedAt ?? r.occurredAt, inputTokens: r.inputTokens, cachedInputTokens: r.cachedInputTokens,
      outputTokens: r.outputTokens, cacheWriteTokens: typeof w === "number" ? w : undefined,
    };
  });
}

export async function runTokenBudgetTick(db: Db, now = new Date()): Promise<void> {
  const cfg: BudgetConfig = normalizeBudgets(await readJson(BUDGET_FILE(), DEFAULT_BUDGETS));
  const history = await readJson<AccountSwitch[]>(HISTORY_FILE(), []);
  const state = await readJson<BudgetState>(STATE_FILE(), { week: "", warned: [], paused: [] });
  const out: Record<string, unknown> = { at: now.toISOString(), budgets: cfg, companies: {} };
  const lifecycle = createAgentLifecycle(db);
  const rows = await db.select({ id: companies.id }).from(companies).where(inArray(companies.status, ["active", "paused"]));
  for (const company of rows) {
    try {
      const usage = await loadUsageRows(db, company.id, weekStart(now));
      const urgent = await db.selectDistinct({ id: issues.assigneeAgentId }).from(issues)
        .where(and(eq(issues.companyId, company.id), eq(issues.priority, "critical"), notInArray(issues.status, ["done", "cancelled"])));
      const urgentIds = new Set(urgent.map(u => u.id).filter((x): x is string => !!x));
      const report = buildReport(usage, history, now, urgentIds);
      const actions = planBudgetActions(report, cfg, state);
      const act: BudgetActuators = {
        comment: async (issueId, body) => { await issueService(db).addComment(issueId, body, {}, { authorType: "system" } as never); },
        pauseAgent: async id => { await lifecycle.pauseAgent(id, TOKEN_BUDGET_HOLD); },
        resumeAgent: async id => {
          // Only lift our own hold; if it is gone (board resumed or re-paused by hand) leave the agent alone.
          const [a] = await db.select({ holds: agents.lifecycleHolds }).from(agents).where(eq(agents.id, id));
          if ((a?.holds ?? []).includes(TOKEN_BUDGET_HOLD)) await lifecycle.resumeAgent(id, TOKEN_BUDGET_HOLD);
        },
      };
      // Agent-scope notices go on the agent's most recently touched open ticket.
      const agentTicket = async (agentId: string) => (await db.select({ id: issues.id }).from(issues)
        .where(and(eq(issues.assigneeAgentId, agentId), notInArray(issues.status, ["done", "cancelled"])))
        .orderBy(sql`${issues.updatedAt} desc`).limit(1))[0]?.id;
      const resolved = new Map<string, string | undefined>();
      for (const a of actions) if ((a.type === "warn" || a.type === "over") && a.scope === "agent") resolved.set(a.id, await agentTicket(a.id));
      await applyBudgetActions(actions, act, a => (a.type === "warn" || a.type === "over") ? (a.scope === "issue" ? a.issueId : resolved.get(a.id)) : undefined);
      (out.companies as Record<string, unknown>)[company.id] = { report, actions };
      if (actions.length) logger.info({ companyId: company.id, actions }, "tvc token budget acted");
    } catch (err) { logger.warn({ err, companyId: company.id }, "tvc token budget tick failed"); }
  }
  await writeJson(USAGE_FILE(), out).catch(err => logger.warn({ err }, "tvc token budget could not write its snapshot"));
  await writeJson(STATE_FILE(), state).catch(() => {});
}

export function startTokenBudget(db: Db): () => void {
  if (process.env.TVC_TOKEN_BUDGET === "off") return () => {};
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runTokenBudgetTick(db); } finally { running = false; }
  };
  const first = setTimeout(() => void tick(), 90_000);
  const timer = setInterval(() => void tick(), TICK_MS);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
