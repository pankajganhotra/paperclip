import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGETS, accountAt, apiEquivalentUsd, buildReport, normalizeBudgets, planBudgetActions, priceFor, weekStart,
  type BudgetState, type UsageRow,
} from "./token-usage.js";

const row = (o: Partial<UsageRow> = {}): UsageRow => ({
  agentId: "a1", agentName: "Engineer", issueId: "i1", issueIdentifier: "TVC-1", issueAssigneeId: "a1", issueStatus: "in_progress", model: "claude-opus-5-5",
  at: new Date("2026-12-16T10:00:00Z"), inputTokens: 1_000_000, cachedInputTokens: 10_000_000, outputTokens: 100_000, ...o,
});
const now = new Date("2026-12-17T12:00:00Z");

describe("pricing", () => {
  it("prices by model family, cache write at 1.25x input", () => {
    expect(priceFor("claude-sonnet-5-5").output).toBe(10);
    expect(priceFor("claude-haiku-5-5").input).toBe(0.1);
    // 1M in + 1M cache write + 1M out + 10M reads on Opus 5.5: 4 + 5 + 20 + 2
    expect(apiEquivalentUsd("claude-opus-5-5", { input: 1e6, cacheWrite: 1e6, output: 1e6, cacheRead: 1e7 })).toBeCloseTo(31);
  });
  it("prices unknown models as Opus", () => expect(priceFor("mystery").input).toBe(5));
});

describe("week and account attribution", () => {
  it("starts the week on Monday 00:00 UTC", () => expect(weekStart(now).toISOString()).toBe("2026-12-14T00:00:00.000Z"));
  it("uses the latest switch at or before the run start", () => {
    const h = [{ at: "2026-12-14T00:00:00Z", account: "personal" as const }, { at: "2026-12-16T09:00:00Z", account: "team" as const }];
    expect(accountAt(h, new Date("2026-12-16T08:59:00Z"))).toBe("personal");
    expect(accountAt(h, new Date("2026-12-16T10:00:00Z"))).toBe("team");
    expect(accountAt([], now)).toBe("unknown");
  });
});

describe("report", () => {
  it("totals per agent, ticket and account, splitting cache writes out of input, ignoring last week", () => {
    const h = [{ at: "2026-12-01T00:00:00Z", account: "team" as const }];
    const r = buildReport([row({ cacheWriteTokens: 200_000 }), row({ at: new Date("2026-12-10T00:00:00Z") })], h, now);
    expect(r.agents.a1!.total).toBe(11_100_000);
    expect(r.agents.a1!.tokens.cacheWrite).toBe(200_000);
    expect(r.issues.i1!.identifier).toBe("TVC-1");
    expect(r.accounts.team!.total).toBe(11_100_000);
    expect(r.agents.a1!.usd).toBeGreaterThan(0);
  });
});

describe("budgets", () => {
  const cfg = normalizeBudgets({ defaults: { agent: 10_000_000, issue: 1e12 }, agents: { zz: -5 } });
  const fresh = (): BudgetState => ({ week: "2026-12-14T00:00:00.000Z", warned: [], paused: [] });
  const rep = (n: number, urgent = false) => buildReport([row({ cachedInputTokens: n, inputTokens: 0, outputTokens: 0 })], [], now, new Set(urgent ? ["a1"] : []));

  it("normalizes junk to defaults", () => {
    expect(normalizeBudgets(null)).toEqual(DEFAULT_BUDGETS);
    expect(cfg.agents).toEqual({});
  });
  it("warns once at 80 %", () => {
    const s = fresh();
    expect(planBudgetActions(rep(8_500_000), cfg, s).map(a => a.type)).toEqual(["warn"]);
    expect(planBudgetActions(rep(9_000_000), cfg, s)).toEqual([]);
  });
  it("at 100 % notifies once and pauses the agent", () => {
    const s = fresh();
    expect(planBudgetActions(rep(10_000_000), cfg, s).map(a => a.type)).toEqual(["over", "pause"]);
    expect(planBudgetActions(rep(11_000_000), cfg, s)).toEqual([]);
  });
  it("keeps urgent agents running", () => {
    expect(planBudgetActions(rep(10_000_000, true), cfg, fresh()).map(a => a.type)).toEqual(["over"]);
  });
  it("resumes after the board raises the budget", () => {
    const s = fresh();
    planBudgetActions(rep(10_000_000), cfg, s);
    const raised = normalizeBudgets({ defaults: { agent: 50_000_000, issue: 1e12 } });
    expect(planBudgetActions(rep(10_000_000), raised, s)).toEqual([{ type: "resume", agentId: "a1" }]);
  });
  it("resumes our pauses and re-arms warnings in a new week", () => {
    const s: BudgetState = { week: "2026-12-07T00:00:00.000Z", warned: ["agent:a1:100"], paused: ["a1"] };
    const acts = planBudgetActions(rep(1), cfg, s);
    expect(acts).toEqual([{ type: "resume", agentId: "a1" }]);
    expect(s).toEqual({ week: "2026-12-14T00:00:00.000Z", warned: [], paused: [] });
  });
  it("a ticket over its own budget pauses its assignee unless urgent", () => {
    const c = normalizeBudgets({ defaults: { agent: 1e12, issue: 1_000_000 } });
    expect(planBudgetActions(rep(2_000_000), c, fresh()).map(a => a.type)).toEqual(["over", "pause"]);
  });
  const tc = normalizeBudgets({ defaults: { agent: 1e12, issue: 1_000_000 } });
  it("pauses the ticket's assignee, not whichever agent ran first", () => {
    const rows = [row({ agentId: "rev", agentName: "Reviewer", cachedInputTokens: 1, inputTokens: 0, outputTokens: 0 }), row({ cachedInputTokens: 2_000_000, inputTokens: 0, outputTokens: 0 })];
    const acts = planBudgetActions(buildReport(rows, [], now), tc, fresh());
    expect(acts.filter(a => a.type === "pause")).toEqual([expect.objectContaining({ agentId: "a1" })]);
  });
  it("releases the assignee once the over-budget ticket closes", () => {
    const s = fresh();
    const mk = (issueStatus: string) => buildReport([row({ cachedInputTokens: 2_000_000, inputTokens: 0, outputTokens: 0, issueStatus })], [], now);
    expect(planBudgetActions(mk("in_progress"), tc, s).map(a => a.type)).toEqual(["over", "pause"]);
    expect(planBudgetActions(mk("done"), tc, s)).toEqual([{ type: "resume", agentId: "a1" }]);
  });
});
