import { describe, expect, it } from "vitest";
import {
  autoRetryBackoffMs, autoRetryDue, autoRetryHistoryComment, autoRetryPolicy,
} from "./auto-retry-policy.js";
import { decideNativeReplacement, type NativeReplacementEvidence } from "./native-replacement-evidence.js";

const safe: NativeReplacementEvidence = {
  failedSession: true, failureMeaningKnown: true, predecessorFenced: true, providerStopped: true,
  workspacePreserved: true, historyComplete: true, effectInventoryComplete: true,
  attempts: 1, invocations: [], apiReceipts: {}, uncertainProviderActions: [],
};
const on = { enabled: true, maxAttempts: 3 };

describe("auto retry policy", () => {
  it("defaults to on with cap 3 and reads env overrides", () => {
    expect(autoRetryPolicy({})).toEqual(on);
    expect(autoRetryPolicy({ PAPERCLIP_AUTO_RETRY_MAX: "5" }).maxAttempts).toBe(5);
    expect(autoRetryPolicy({ PAPERCLIP_AUTO_RETRY_ENABLED: "false" }).enabled).toBe(false);
  });
  it("retries a safe failure", () =>
    expect(decideNativeReplacement(safe, on)).toEqual({ allowed: true, remainingAttempts: 2 }));
  it("retries at once unless PAPERCLIP_AUTO_RETRY_BACKOFF is set (upstream behaviour)", () => {
    const t = new Date("2026-01-01T00:00:00Z");
    expect(autoRetryDue(1, t, t, {})).toBe(true);
  });
  it("respects PAPERCLIP_AUTO_RETRY_BACKOFF=2,8,30 (minutes, last step repeats)", () => {
    const env = { PAPERCLIP_AUTO_RETRY_BACKOFF: "2,8,30" };
    const t = new Date("2026-01-01T00:00:00Z");
    const at = (m: number) => new Date(t.getTime() + m * 60_000);
    expect(autoRetryBackoffMs(1, env)).toBe(120_000);
    expect(autoRetryBackoffMs(2, env)).toBe(480_000);
    expect(autoRetryBackoffMs(3, env)).toBe(1_800_000);
    expect(autoRetryBackoffMs(4, env)).toBe(1_800_000);
    expect(autoRetryDue(1, t, at(1), env)).toBe(false);
    expect(autoRetryDue(1, t, at(2), env)).toBe(true);
    expect(autoRetryDue(2, t, at(7), env)).toBe(false);
    expect(autoRetryDue(2, t, at(8), env)).toBe(true);
  });
  it("stops at the cap and posts a history", () => {
    const d = decideNativeReplacement({ ...safe, attempts: 3 }, on);
    expect(d).toMatchObject({ allowed: false, cause: "execution_recovery_budget_exhausted" });
    expect(autoRetryHistoryComment(3, null, "native_provider_terminal_failed")).toContain("3 attempts");
    expect(decideNativeReplacement({ ...safe, attempts: 4 }, { enabled: true, maxAttempts: 5 }).allowed).toBe(true);
  });
  it("a fresh streak (attempts reset after success) retries again", () =>
    expect(decideNativeReplacement({ ...safe, attempts: 1 }, on).allowed).toBe(true));
  it("does nothing when switched off", () =>
    expect(decideNativeReplacement(safe, { enabled: false, maxAttempts: 3 })).toMatchObject({ allowed: false, cause: "auto_retry_disabled" }));
  it("keeps the hold for non-repeatable causes", () => {
    expect(decideNativeReplacement({ ...safe, failureMeaningKnown: false }, on)).toMatchObject({ cause: "provider_failure_meaning_unverified" });
    expect(decideNativeReplacement({ ...safe, uncertainProviderActions: ["x"] }, on)).toMatchObject({ cause: "uncertain_provider_action" });
    expect(decideNativeReplacement({ ...safe, effectInventoryComplete: false }, on)).toMatchObject({ cause: "provider_effect_inventory_unavailable" });
  });
});
