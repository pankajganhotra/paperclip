/**
 * Pure decision logic (no imports, so unit tests stay light).
 * Stale / blocked hand-off recovery (TVC fork patch 5, TVCA-563). Replaces most of the external paperclip-unstick script.
 *   a) `blocked` issue whose blockers are all done/cancelled      -> back to `todo`, wake the assignee
 *   b) `todo`/`in_progress` with no live run and no progress for N min -> wake the assignee (max W times),
 *      then escalate once to the parent's assignee (else the assignee's manager)
 *   c) the same check skips agents that are not invokable, without using up the cap, so the wake
 *      happens once the agent is invokable again (stranded assignments)
 * Switches: PAPERCLIP_STALE_HANDOFF_ENABLED=false (off), PAPERCLIP_STALE_HANDOFF_MINUTES (30), PAPERCLIP_STALE_HANDOFF_MAX_WAKES (2).
 */
export interface StaleHandoffPolicy { enabled: boolean; staleMs: number; maxWakes: number }

export function staleHandoffPolicy(env: NodeJS.ProcessEnv = process.env): StaleHandoffPolicy {
  const flag = env.PAPERCLIP_STALE_HANDOFF_ENABLED?.trim().toLowerCase();
  const minutes = Number.parseInt(env.PAPERCLIP_STALE_HANDOFF_MINUTES ?? "", 10);
  const max = Number.parseInt(env.PAPERCLIP_STALE_HANDOFF_MAX_WAKES ?? "", 10);
  return {
    enabled: !(flag === "false" || flag === "0" || flag === "off"),
    staleMs: (Number.isInteger(minutes) && minutes > 0 ? minutes : 30) * 60_000,
    maxWakes: Number.isInteger(max) && max >= 0 ? max : 2,
  };
}

export interface StaleHandoffCandidate {
  status: string;
  updatedAt: Date;
  monitorNextCheckAt: Date | null;
  hasLiveRun: boolean;
  assigneeInvokable: boolean;
  blockerStatuses: string[];
  /** Stale wakes already sent since the issue last changed, and when the latest went out. */
  wakesSinceUpdate: number;
  lastWakeAt: Date | null;
  escalatedSinceUpdate: boolean;
  escalationAgentId: string | null;
  /** False while the company is paused (owner Off or usage governor): do nothing, wakes would be refused. */
  companyActive: boolean;
}

export type StaleHandoffAction =
  | { kind: "unblock_and_wake" }
  | { kind: "wake"; attempt: number }
  | { kind: "escalate"; agentId: string }
  | { kind: "skip"; reason: string };

export function planStaleHandoff(c: StaleHandoffCandidate, policy: StaleHandoffPolicy, now: Date): StaleHandoffAction {
  const skip = (reason: string): StaleHandoffAction => ({ kind: "skip", reason });
  if (!policy.enabled) return skip("disabled");
  if (!c.companyActive) return skip("company_inactive");
  if (c.hasLiveRun) return skip("live_run");
  if (c.monitorNextCheckAt && c.monitorNextCheckAt.getTime() > now.getTime()) return skip("monitor_pending");
  if (!c.assigneeInvokable) return skip("assignee_not_invokable");
  const quietSince = Math.max(c.updatedAt.getTime(), c.lastWakeAt?.getTime() ?? 0);
  if (now.getTime() - quietSince < policy.staleMs) return skip("not_stale_yet");
  if (c.status === "blocked") {
    const resolved = c.blockerStatuses.length > 0 && c.blockerStatuses.every(s => s === "done" || s === "cancelled");
    return resolved ? { kind: "unblock_and_wake" } : skip("still_blocked");
  }
  if (c.status !== "todo" && c.status !== "in_progress") return skip("status");
  if (c.blockerStatuses.some(s => s !== "done" && s !== "cancelled")) return skip("has_open_blockers");
  if (c.wakesSinceUpdate < policy.maxWakes) return { kind: "wake", attempt: c.wakesSinceUpdate + 1 };
  if (c.escalatedSinceUpdate || !c.escalationAgentId) return skip("cap_reached");
  return { kind: "escalate", agentId: c.escalationAgentId };
}


export interface StaleHandoffWakeRow { reason: string; requestedAt: Date; attempt?: number | null }

/**
 * Chain state from earlier wake rows. Each pass adds a system comment (which bumps issues.updatedAt) before its
 * wake, so wake rows cannot be filtered by `requestedAt >= updatedAt`: the previous wake is always older. Instead
 * the latest wake carries the cumulative `attempt`, and it counts only when no one touched the issue after our own
 * comment + wake (requestedAt >= updatedAt). Any other change to the issue starts the chain over.
 */
export function staleHandoffChainState(
  wakes: StaleHandoffWakeRow[], updatedAt: Date, staleReason: string, escalationReason: string,
): { wakesSinceUpdate: number; lastWakeAt: Date | null; escalatedSinceUpdate: boolean } {
  const latest = wakes
    .filter(w => w.reason === staleReason || w.reason === escalationReason)
    .sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())[0];
  if (!latest || latest.requestedAt.getTime() < updatedAt.getTime()) {
    return { wakesSinceUpdate: 0, lastWakeAt: null, escalatedSinceUpdate: false };
  }
  return {
    wakesSinceUpdate: Math.max(1, latest.attempt ?? 1),
    lastWakeAt: latest.requestedAt,
    escalatedSinceUpdate: latest.reason === escalationReason,
  };
}
