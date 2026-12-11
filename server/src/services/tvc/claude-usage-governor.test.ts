import { describe, expect, it } from "vitest";
import { decide, readGovernorThresholds, type GovernorInput } from "./claude-usage-governor.js";

const base = (over: Partial<GovernorInput>): GovernorInput => ({
  usage: { personal: { h5: 0.1, d7: 0.1 }, team: { h5: 0.1, d7: 0.1 } },
  active: "personal", companyStatus: "active", pauseReason: null, ceiling: 0.7, resume: 0.5, ...over,
});

describe("claude usage governor", () => {
  it("switches off an account at the ceiling to the one with room", () => {
    expect(decide(base({ usage: { personal: { h5: 0.72, d7: 0.2 }, team: { h5: 0.3, d7: 0.3 } } }))).toEqual({ switchTo: "team" });
  });
  it("counts the 7 d window too", () => {
    expect(decide(base({ usage: { personal: { h5: 0.1, d7: 0.75 }, team: { h5: 0.3, d7: 0.3 } } }))).toEqual({ switchTo: "team" });
  });
  it("pauses when both accounts are at the ceiling in either window", () => {
    expect(decide(base({ usage: { personal: { h5: 0.72, d7: 0.1 }, team: { h5: 0.1, d7: 0.7 } } }))).toEqual({ pause: true });
  });
  it("resumes a governor pause once the best account is at or below resume, switching to it", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "system",
      usage: { personal: { h5: 0.8, d7: 0.2 }, team: { h5: 0.45, d7: 0.2 } } }))).toEqual({ resume: true, switchTo: "team" });
  });
  it("stays paused between resume and ceiling (hysteresis)", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "system",
      usage: { personal: { h5: 0.8, d7: 0.2 }, team: { h5: 0.6, d7: 0.2 } } }))).toEqual({});
  });
  it("never overrides the owner's manual Off", () => {
    expect(decide(base({ companyStatus: "paused", pauseReason: "manual" }))).toEqual({});
  });
  it("treats a failed probe as unknown: nothing when both fail", () => {
    expect(decide(base({ usage: { personal: { h5: null, d7: null }, team: { h5: null, d7: null } } }))).toEqual({});
  });
  it("with one probe failed, may switch to the known account but never pauses", () => {
    expect(decide(base({ usage: { personal: { h5: 0.9, d7: 0.9 }, team: { h5: null, d7: null } } }))).toEqual({});
    expect(decide(base({ active: "team", usage: { personal: { h5: 0.2, d7: 0.2 }, team: { h5: null, d7: null } } }))).toEqual({});
    expect(decide(base({ usage: { personal: { h5: 0.9, d7: 0.9 }, team: { h5: 0.2, d7: null } } }))).toEqual({ switchTo: "team" });
  });
  it("reads thresholds from TVC_USAGE_CEILING / TVC_USAGE_RESUME percentages", () => {
    expect(readGovernorThresholds({})).toEqual({ ceiling: 0.7, resume: 0.5 });
    expect(readGovernorThresholds({ TVC_USAGE_CEILING: "80", TVC_USAGE_RESUME: "40" })).toEqual({ ceiling: 0.8, resume: 0.4 });
  });
});
