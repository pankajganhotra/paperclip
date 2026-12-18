// TVC: token-based usage and budgets. Pure functions over cost_events rows (Paperclip already stores
// tokens, model, agent, issue and run per event); no new tables. The weekly % governor stays the outer limit.
import type { ClaudeAccount } from "./claude-usage-governor.js";

export type Account = ClaudeAccount | "unknown";
/** USD per million tokens, Anthropic list prices (checked 2026-12-17). Cache write = 1.25x input. */
export interface ModelPrice { input: number; output: number; cacheRead: number }
const PRICES: Array<[RegExp, ModelPrice]> = [
  [/fable-5-2|mythos-5-2/, { input: 8, output: 40, cacheRead: 0.2 }],
  [/fable|mythos/, { input: 10, output: 50, cacheRead: 1 }],
  [/opus-5-5/, { input: 4, output: 20, cacheRead: 0.2 }],
  [/opus/, { input: 5, output: 25, cacheRead: 0.5 }],
  [/sonnet-5/, { input: 2, output: 10, cacheRead: 0.1 }],
  [/sonnet/, { input: 3, output: 15, cacheRead: 0.3 }],
  [/haiku-5/, { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  [/haiku/, { input: 1, output: 5, cacheRead: 0.1 }],
];
const FALLBACK_PRICE = PRICES[3]![1]; // unknown model: price as Opus so budgets err on the safe side

export function priceFor(model: string): ModelPrice {
  return PRICES.find(([re]) => re.test(model))?.[1] ?? FALLBACK_PRICE;
}

export interface UsageRow {
  agentId: string | null;
  agentName: string | null;
  issueId: string | null;
  issueIdentifier: string | null;
  issuePriority?: string | null;
  /** The ticket's current assignee and status, not the agent that happened to run this row. */
  issueAssigneeId?: string | null;
  issueStatus?: string | null;
  model: string;
  /** Run start, falling back to the event time: the token is resolved when the run starts. */
  at: Date;
  /** input_tokens as stored by Paperclip: uncached input plus cache writes. */
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** From reported usage when the runtime split it out; they are inside inputTokens. */
  cacheWriteTokens?: number;
}

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }
export const emptyTokens = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export const totalTokens = (t: Tokens) => t.input + t.output + t.cacheRead + t.cacheWrite;

export function rowTokens(r: UsageRow): Tokens {
  const cacheWrite = Math.min(r.cacheWriteTokens ?? 0, r.inputTokens);
  return { input: r.inputTokens - cacheWrite, output: r.outputTokens, cacheRead: r.cachedInputTokens, cacheWrite };
}

/** What this usage would cost on the API at list price. */
export function apiEquivalentUsd(model: string, t: Tokens): number {
  const p = priceFor(model);
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.input * 1.25) / 1e6;
}

/** Monday 00:00 UTC of the week containing `d`. */
export function weekStart(d: Date): Date {
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

export interface AccountSwitch { at: string; account: ClaudeAccount }
/** The account whose token a run started with: the latest switch at or before `at`. */
export function accountAt(history: AccountSwitch[], at: Date): Account {
  let found: Account = "unknown";
  let best = -Infinity;
  for (const s of history) {
    const t = Date.parse(s.at);
    if (t <= at.getTime() && t >= best) { best = t; found = s.account; }
  }
  return found;
}

export interface Bucket { tokens: Tokens; total: number; usd: number; byAccount: Record<string, { total: number; usd: number }> }
export interface UsageReport {
  weekStart: string;
  agents: Record<string, Bucket & { name: string; urgent: boolean }>;
  issues: Record<string, Bucket & { identifier: string; agentId: string | null; urgent: boolean; open: boolean }>;
  accounts: Record<string, { total: number; usd: number }>;
}

const newBucket = (): Bucket => ({ tokens: emptyTokens(), total: 0, usd: 0, byAccount: {} });
function add(b: Bucket, t: Tokens, usd: number, account: Account) {
  for (const k of Object.keys(t) as (keyof Tokens)[]) b.tokens[k] += t[k];
  const n = totalTokens(t);
  b.total += n; b.usd += usd;
  const a = (b.byAccount[account] ??= { total: 0, usd: 0 });
  a.total += n; a.usd += usd;
}

export function buildReport(rows: UsageRow[], history: AccountSwitch[], now: Date, urgentAgentIds = new Set<string>()): UsageReport {
  const start = weekStart(now);
  const report: UsageReport = { weekStart: start.toISOString(), agents: {}, issues: {}, accounts: {} };
  for (const r of rows) {
    if (r.at < start) continue;
    const t = rowTokens(r);
    const usd = apiEquivalentUsd(r.model, t);
    const account = accountAt(history, r.at);
    const acc = (report.accounts[account] ??= { total: 0, usd: 0 });
    acc.total += totalTokens(t); acc.usd += usd;
    if (r.agentId) {
      const a = (report.agents[r.agentId] ??= { ...newBucket(), name: r.agentName ?? r.agentId, urgent: urgentAgentIds.has(r.agentId) });
      add(a, t, usd, account);
    }
    if (r.issueId) {
      const i = (report.issues[r.issueId] ??= { ...newBucket(), identifier: r.issueIdentifier ?? r.issueId, agentId: r.issueAssigneeId ?? null, urgent: r.issuePriority === "critical", open: r.issueStatus !== "done" && r.issueStatus !== "cancelled" });
      add(i, t, usd, account);
    }
  }
  return report;
}

export interface BudgetConfig {
  /** Weekly token cap per agent / per ticket (all four token kinds). */
  defaults: { agent: number; issue: number };
  /** Board overrides keyed by agent id or issue identifier (e.g. "TVC-60"); 0 or absent = default. */
  agents: Record<string, number>;
  issues: Record<string, number>;
}
export const DEFAULT_BUDGETS: BudgetConfig = { defaults: { agent: 150_000_000, issue: 60_000_000 }, agents: {}, issues: {} };

export function normalizeBudgets(raw: unknown): BudgetConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<BudgetConfig>;
  const num = (v: unknown, d: number) => (typeof v === "number" && v > 0 ? v : d);
  const map = (m: unknown) => Object.fromEntries(Object.entries((m && typeof m === "object" ? m : {}) as Record<string, unknown>)
    .filter(([, v]) => typeof v === "number" && v > 0)) as Record<string, number>;
  return {
    defaults: { agent: num(r.defaults?.agent, DEFAULT_BUDGETS.defaults.agent), issue: num(r.defaults?.issue, DEFAULT_BUDGETS.defaults.issue) },
    agents: map(r.agents), issues: map(r.issues),
  };
}

/** Our own lifecycle hold name, so a resume never lifts a pause the board made by hand. */
export const TOKEN_BUDGET_HOLD = "tvc_token_budget";

export interface BudgetState { week: string; warned: string[]; paused: string[] }
export type BudgetAction =
  | { type: "warn"; scope: "agent" | "issue"; id: string; label: string; used: number; limit: number; issueId?: string }
  | { type: "over"; scope: "agent" | "issue"; id: string; label: string; used: number; limit: number; issueId?: string }
  | { type: "pause"; agentId: string; reason: string }
  | { type: "resume"; agentId: string };

/** Decide what to do this tick. `state` is mutated to remember warnings and our own pauses. */
export function planBudgetActions(report: UsageReport, cfg: BudgetConfig, state: BudgetState): BudgetAction[] {
  const actions: BudgetAction[] = [];
  if (state.week !== report.weekStart) {
    // New week: everything we paused comes back, warnings can fire again.
    for (const id of state.paused) actions.push({ type: "resume", agentId: id });
    state.week = report.weekStart; state.warned = []; state.paused = [];
  }
  const toPause = new Map<string, string>();
  const check = (scope: "agent" | "issue", id: string, label: string, used: number, limit: number, agentId: string | null, urgent: boolean, issueId?: string, holds = true) => {
    const pct = used / limit;
    if (pct >= 0.8 && pct < 1 && !state.warned.includes(`${scope}:${id}:80`)) {
      state.warned.push(`${scope}:${id}:80`);
      actions.push({ type: "warn", scope, id, label, used, limit, issueId });
    }
    if (pct >= 1) {
      if (!state.warned.includes(`${scope}:${id}:100`)) {
        state.warned.push(`${scope}:${id}:100`);
        actions.push({ type: "over", scope, id, label, used, limit, issueId });
      }
      if (agentId && !urgent && holds) toPause.set(agentId, `${scope} ${label} is over its weekly token budget`);
    }
  };
  for (const [id, a] of Object.entries(report.agents)) check("agent", id, a.name, a.total, cfg.agents[id] ?? cfg.defaults.agent, id, a.urgent);
  for (const [id, i] of Object.entries(report.issues)) {
    // An over-budget ticket holds its current assignee only while the ticket is open and the agent has no urgent work.
    const agentUrgent = i.agentId ? report.agents[i.agentId]?.urgent ?? false : false;
    check("issue", id, i.identifier, i.total, cfg.issues[i.identifier] ?? cfg.defaults.issue, i.agentId, i.urgent || agentUrgent, id, i.open);
  }
  for (const [agentId, reason] of toPause) {
    if (!state.paused.includes(agentId)) { state.paused.push(agentId); actions.push({ type: "pause", agentId, reason }); }
  }
  // Board raised a limit mid-week: release agents no longer over.
  for (const agentId of [...state.paused]) {
    if (!toPause.has(agentId)) { state.paused = state.paused.filter(x => x !== agentId); actions.push({ type: "resume", agentId }); }
  }
  return actions;
}
