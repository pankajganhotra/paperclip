import { describe, expect, it, vi } from "vitest";

// Must run before usage-governor-loop.js is imported: it reads TVC_USAGE_STATE once, at load.
vi.hoisted(() => { process.env.TVC_USAGE_STATE = "/tmp/tvc-gov-test.json"; });

const update = vi.fn(async () => ({}));
vi.mock("../companies.js", () => ({ companyService: () => ({ update }) }));
vi.mock("../secrets.js", () => ({
  secretService: () => ({
    getByName: async (_c: string, name: string) => ({ id: name }),
    resolveSecretValue: async () => "tok",
  }),
}));
vi.mock("./active-claude-token.js", async (orig) => ({
  ...(await orig<typeof import("./active-claude-token.js")>()),
  getActiveClaudeAccount: async () => "personal",
  setActiveClaudeToken: vi.fn(async () => {}),
}));

vi.mock("./token-budget-loop.js", () => ({ recordAccountSwitch: vi.fn(async () => {}) }));
import { runUsageGovernorTick } from "./usage-governor-loop.js";

/** Fake db: each select(...).from(...).where(...) resolves to the next queued result. */
function fakeDb(results: unknown[][]) {
  const chain = { from: () => chain, where: () => Promise.resolve(results.shift() ?? []) };
  return { select: () => chain } as any;
}
const low = async () => ({ h5: 0.1, d7: 0.1 });
const high = async () => ({ h5: 0.9, d7: 0.9 });

describe("governor never overrides an owner Off pressed mid-tick", () => {
  process.env.TVC_USAGE_STATE = "/tmp/tvc-gov-test.json";
  it("does not resume when the owner switched a system pause to manual during the probes", async () => {
    update.mockClear();
    const db = fakeDb([[{ id: "c1", status: "paused", pauseReason: "system" }], [{ status: "paused", pauseReason: "manual" }]]);
    await runUsageGovernorTick(db, low);
    expect(update).not.toHaveBeenCalled();
  });
  it("does not pause over a state that changed during the probes", async () => {
    update.mockClear();
    const db = fakeDb([[{ id: "c1", status: "active", pauseReason: null }], [{ status: "paused", pauseReason: "manual" }]]);
    await runUsageGovernorTick(db, high);
    expect(update).not.toHaveBeenCalled();
  });
  it("still resumes its own pause when nothing changed", async () => {
    update.mockClear();
    const db = fakeDb([[{ id: "c1", status: "paused", pauseReason: "system" }], [{ status: "paused", pauseReason: "system" }]]);
    await runUsageGovernorTick(db, low);
    expect(update).toHaveBeenCalledWith("c1", { status: "active", pauseReason: null, pausedAt: null });
  });
});
