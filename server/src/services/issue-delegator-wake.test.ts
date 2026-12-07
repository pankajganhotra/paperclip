import { describe, expect, it } from "vitest";
import { resolveDelegatorWakeTarget, type DelegatorWakeInput } from "./issue-delegator-wake.js";

const ATLAS = "11111111-1111-4111-8111-111111111111";
const BOLT = "22222222-2222-4222-8222-222222222222";
const LENS = "33333333-3333-4333-8333-333333333333";

const base: DelegatorWakeInput = {
  previousStatus: "in_progress",
  nextStatus: "done",
  assigneeAgentId: BOLT,
  createdByAgentId: ATLAS,
  actorAgentId: BOLT,
  parent: { id: "p1", assigneeAgentId: LENS, status: "in_progress" },
};
const target = (over: Partial<DelegatorWakeInput>) => resolveDelegatorWakeTarget({ ...base, ...over });

describe("delegator wake", () => {
  it.each(["done", "in_review", "blocked"])("wakes the creating agent once on %s (in_review = needs_review)", (nextStatus) => {
    expect(target({ nextStatus })).toEqual({ agentId: ATLAS, wakeOnParent: true });
  });

  it("falls back to the parent's assignee when no agent created the task", () => {
    expect(target({ createdByAgentId: null })).toEqual({ agentId: LENS, wakeOnParent: true });
  });

  it("wakes on the child itself when there is no open parent", () => {
    expect(target({ parent: null })).toEqual({ agentId: ATLAS, wakeOnParent: false });
    expect(target({ parent: { id: "p1", assigneeAgentId: LENS, status: "done" } }))
      .toEqual({ agentId: ATLAS, wakeOnParent: false });
  });

  it("does not wake for self-created tasks", () => {
    expect(target({ createdByAgentId: BOLT })).toBeNull();
  });

  it("does not wake when the delegator made the change itself", () => {
    expect(target({ actorAgentId: ATLAS })).toBeNull();
  });

  it("does not wake without a status change or for other statuses", () => {
    expect(target({ previousStatus: "done" })).toBeNull();
    expect(target({ nextStatus: "in_progress" })).toBeNull();
    expect(target({ nextStatus: "cancelled" })).toBeNull();
  });

  it("does not wake when nobody delegated it", () => {
    expect(target({ createdByAgentId: null, parent: null })).toBeNull();
  });
});
