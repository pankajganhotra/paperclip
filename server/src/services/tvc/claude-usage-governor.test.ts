import { describe, expect, it } from "vitest";
import { decide, readGovernorThresholds, type GovernorInput } from "./claude-usage-governor.js";

const thresholds = { weekly: { ceiling: 0.7, resume: 0.65 }, session: { ceiling: 0.9, resume: 0.6 } };
const base = (over: Partial<GovernorInput>): GovernorInput => ({
  usage: { personal: { h5: 0.1, d7: 0.1 }, team: { h5: 0.1, d7: 0.1 } },
  active: "personal", companyStatus: "active", pauseReason: null, thresholds, ...over,
});

describe("claude usage governor", () => {
  it("keeps going on a busy session while the week has room", () => {
    expect(decide(base({ usage: { personal: { h5: 0.75, d7: 0.2 }, team: { h5: 0.85, d7: 0.3 } } }))).toEqual({});
  });
  it("switches off an account at the weekly cap to the one with room", () => {
    expect(decide(base({ usage: { personal: { h5: 0.1, d7: 0.72 }, team: { h5: 0.3, d7: 0.3 } } }))).toEqual({ switchTo: "team" });
  });
  it("switches off an account at the session cap", () => {
    expect(decide(base({ usage: { personal: { h5: 0.92, d7: 0.2 }, team: { h5: 0.3, d7: 0.3 } } }))).toEqual({ switchTo: "team" });
  });
  it("pauses when both accounts are at a cap in either window", () => {
    expect(decide(base({ usage: { personal: { h5: 0.95, d7: 0.1 }, team: { h5: 0.1, d7: 0.7 } } }))).toEqual({ pause: true });
  });
  it("resumes once the best account is under both resume levels, switching to it", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "system",
      usage: { personal: { h5: 0.95, d7: 0.2 }, team: { h5: 0.55, d7: 0.6 } } }))).toEqual({ resume: true, switchTo: "team" });
  });
  it("stays paused between resume and cap (hysteresis)", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "system",
      usage: { personal: { h5: 0.95, d7: 0.2 }, team: { h5: 0.2, d7: 0.68 } } }))).toEqual({});
  });
  it("owner override: never pauses past the caps, still moves to the account with more room", () => {
    const over = { personal: { h5: 1.01, d7: 0.2 }, team: { h5: 0.25, d7: 0.8 } };
    expect(decide(base({ usage: over }))).toEqual({ pause: true });
    expect(decide(base({ usage: over, ownerOverride: true }))).toEqual({ switchTo: "team" });
    expect(decide(base({ active: "team", usage: over, ownerOverride: true }))).toEqual({});
  });
  it("never overrides the owner's manual Off", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "manual" }))).toEqual({});
  });
  it("treats a failed probe as unknown: nothing when both fail", () => {
    expect(decide(base({ usage: { personal: { h5: null, d7: null }, team: { h5: null, d7: null } } }))).toEqual({});
  });
  it("with one probe failed, may switch to the known account but never pauses", () => {
    expect(decide(base({ usage: { personal: { h5: 0.95, d7: 0.9 }, team: { h5: null, d7: null } } }))).toEqual({});
    expect(decide(base({ active: "team", usage: { personal: { h5: 0.2, d7: 0.2 }, team: { h5: null, d7: null } } }))).toEqual({});
    expect(decide(base({ usage: { personal: { h5: 0.95, d7: 0.9 }, team: { h5: 0.2, d7: null } } }))).toEqual({ switchTo: "team" });
  });
  it("reads weekly and session thresholds from env percentages", () => {
    expect(readGovernorThresholds({})).toEqual(thresholds);
    expect(readGovernorThresholds({ TVC_USAGE_WEEKLY_CEILING: "80", TVC_USAGE_WEEKLY_RESUME: "75", TVC_USAGE_SESSION_CEILING: "95", TVC_USAGE_SESSION_RESUME: "50" }))
      .toEqual({ weekly: { ceiling: 0.8, resume: 0.75 }, session: { ceiling: 0.95, resume: 0.5 } });
  });
});

describe("free fallback", () => {
  const usage = { personal: { h5: 0.5, d7: 1 }, team: { h5: 0.5, d7: 1 } };
  const base = { usage, active: "personal" as const, companyStatus: "active", pauseReason: null, thresholds: readGovernorThresholds({}) };
  it("engages the free tier instead of pausing when both accounts are capped", () => {
    expect(decide({ ...base, freeFallback: true })).toEqual({ freeTier: "on" });
    expect(decide({ ...base })).toEqual({ pause: true });
  });
  it("stays on the free tier while capped, leaves it once an account is under its resume level", () => {
    expect(decide({ ...base, freeFallback: true, freeTier: true })).toEqual({});
    const ok = { ...usage, team: { h5: 0.1, d7: 0.2 } };
    expect(decide({ ...base, usage: ok, freeFallback: true, freeTier: true })).toEqual({ freeTier: "off", switchTo: "team" });
  });
  it("turns a system pause into the free tier", () => {
    expect(decide({ ...base, companyStatus: "paused", pauseReason: "system", freeFallback: true })).toEqual({ resume: true, freeTier: "on" });
  });
});
