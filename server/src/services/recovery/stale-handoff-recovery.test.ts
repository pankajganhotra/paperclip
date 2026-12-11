import { describe, expect, it } from "vitest";
import { planStaleHandoff, staleHandoffChainState, staleHandoffPolicy, type StaleHandoffCandidate } from "./stale-handoff-plan.js";

const now = new Date("2026-12-07T12:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const policy = staleHandoffPolicy({});
const base: StaleHandoffCandidate = {
  status: "in_progress", updatedAt: ago(45), monitorNextCheckAt: null, hasLiveRun: false, assigneeInvokable: true,
  blockerStatuses: [], wakesSinceUpdate: 0, lastWakeAt: null, escalatedSinceUpdate: false, escalationAgentId: "atlas", companyActive: true,
};
const plan = (over: Partial<StaleHandoffCandidate>, p = policy) => planStaleHandoff({ ...base, ...over }, p, now);

describe("policy", () => {
  it("defaults and switch", () => {
    expect(policy).toEqual({ enabled: true, staleMs: 30 * 60_000, maxWakes: 2 });
    expect(staleHandoffPolicy({ PAPERCLIP_STALE_HANDOFF_ENABLED: "false" }).enabled).toBe(false);
    expect(staleHandoffPolicy({ PAPERCLIP_STALE_HANDOFF_MINUTES: "10", PAPERCLIP_STALE_HANDOFF_MAX_WAKES: "1" }))
      .toEqual({ enabled: true, staleMs: 10 * 60_000, maxWakes: 1 });
  });
  it("does nothing when switched off", () => {
    expect(plan({}, { ...policy, enabled: false })).toEqual({ kind: "skip", reason: "disabled" });
  });
});

describe("company paused (owner Off or usage governor)", () => {
  it("never wakes, unblocks or escalates while the company is not active", () => {
    expect(plan({ companyActive: false })).toEqual({ kind: "skip", reason: "company_inactive" });
    expect(plan({ companyActive: false, status: "blocked", blockerStatuses: ["done"] })).toEqual({ kind: "skip", reason: "company_inactive" });
    expect(plan({ companyActive: false, wakesSinceUpdate: 2, lastWakeAt: ago(35) })).toEqual({ kind: "skip", reason: "company_inactive" });
  });
});

describe("(a) blocked on resolved blockers", () => {
  it("unblocks and wakes when every blocker is done or cancelled", () => {
    expect(plan({ status: "blocked", blockerStatuses: ["done", "cancelled"] })).toEqual({ kind: "unblock_and_wake" });
  });
  it("leaves it when a blocker is open, or there are no blockers recorded", () => {
    expect(plan({ status: "blocked", blockerStatuses: ["done", "in_progress"] })).toEqual({ kind: "skip", reason: "still_blocked" });
    expect(plan({ status: "blocked" })).toEqual({ kind: "skip", reason: "still_blocked" });
  });
});

describe("(b) stale todo / in_progress", () => {
  it("wakes the assignee when stale with no live run", () => {
    expect(plan({})).toEqual({ kind: "wake", attempt: 1 });
    expect(plan({ status: "todo" })).toEqual({ kind: "wake", attempt: 1 });
  });
  it("skips fresh, live-run, monitored and open-blocker issues", () => {
    expect(plan({ updatedAt: ago(10) })).toEqual({ kind: "skip", reason: "not_stale_yet" });
    expect(plan({ hasLiveRun: true })).toEqual({ kind: "skip", reason: "live_run" });
    expect(plan({ monitorNextCheckAt: new Date(now.getTime() + 60_000) })).toEqual({ kind: "skip", reason: "monitor_pending" });
    expect(plan({ blockerStatuses: ["todo"] })).toEqual({ kind: "skip", reason: "has_open_blockers" });
  });
  it("waits a full interval after each wake", () => {
    expect(plan({ wakesSinceUpdate: 1, lastWakeAt: ago(5) })).toEqual({ kind: "skip", reason: "not_stale_yet" });
    expect(plan({ wakesSinceUpdate: 1, lastWakeAt: ago(35) })).toEqual({ kind: "wake", attempt: 2 });
  });
});

describe("caps", () => {
  it("escalates once after the wake cap, then stops", () => {
    expect(plan({ wakesSinceUpdate: 2, lastWakeAt: ago(35) })).toEqual({ kind: "escalate", agentId: "atlas" });
    expect(plan({ wakesSinceUpdate: 2, lastWakeAt: ago(35), escalatedSinceUpdate: true })).toEqual({ kind: "skip", reason: "cap_reached" });
    expect(plan({ wakesSinceUpdate: 2, lastWakeAt: ago(35), escalationAgentId: null })).toEqual({ kind: "skip", reason: "cap_reached" });
  });
  it("max wakes 0 escalates straight away", () => {
    expect(plan({}, { ...policy, maxWakes: 0 })).toEqual({ kind: "escalate", agentId: "atlas" });
  });
});

describe("(c) stranded assignment", () => {
  it("waits while the agent is not invokable and wakes once it is, with the cap untouched", () => {
    expect(plan({ assigneeInvokable: false, wakesSinceUpdate: 0 })).toEqual({ kind: "skip", reason: "assignee_not_invokable" });
    expect(plan({ assigneeInvokable: true, wakesSinceUpdate: 0 })).toEqual({ kind: "wake", attempt: 1 });
  });
});

describe("cumulative wake count across passes", () => {
  const S = "issue_stale_handoff", E = "issue_stale_handoff_escalated";
  // Mimics a sweep: each pass adds a system comment (bumps updatedAt) and then a wake (requestedAt just after).
  it("escalates after maxWakes passes even though every comment bumps updatedAt", () => {
    const wakes: { reason: string; requestedAt: Date; attempt: number }[] = [];
    let updatedAt = new Date(now.getTime() - 45 * 60_000);
    let t = now.getTime();
    const kinds: string[] = [];
    for (let pass = 0; pass < 5; pass++) {
      const chain = staleHandoffChainState(wakes, updatedAt, S, E);
      const action = planStaleHandoff({ ...base, updatedAt, ...chain }, policy, new Date(t));
      kinds.push(action.kind);
      if (action.kind === "skip") { t += 31 * 60_000; continue; }
      updatedAt = new Date(t); // addSystemComment
      const attempt = action.kind === "wake" ? action.attempt : policy.maxWakes;
      wakes.push({ reason: action.kind === "wake" ? S : E, requestedAt: new Date(t + 5), attempt });
      t += 31 * 60_000;
    }
    expect(kinds).toEqual(["wake", "wake", "escalate", "skip", "skip"]);
  });
  it("restarts the chain when someone touched the issue after our wake", () => {
    const wakes = [{ reason: S, requestedAt: ago(40), attempt: 2 }];
    expect(staleHandoffChainState(wakes, ago(10), S, E).wakesSinceUpdate).toBe(0);
    expect(staleHandoffChainState(wakes, ago(41), S, E).wakesSinceUpdate).toBe(2);
  });
  it("counts escalation as the chain end", () => {
    const st = staleHandoffChainState([{ reason: E, requestedAt: ago(5), attempt: 2 }], ago(6), S, E);
    expect(st).toMatchObject({ wakesSinceUpdate: 2, escalatedSinceUpdate: true });
  });
});
