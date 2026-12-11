import { describe, expect, it } from "vitest";
import {
  commentMentionsAgent,
  extractMentionedAgentIds,
  planMentionWakes,
} from "./issue-mention-wake.js";

const ATLAS = { id: "11111111-1111-4111-8111-111111111111", name: "Atlas" };
const BOLT = { id: "22222222-2222-4222-8222-222222222222", name: "Bolt" };
const agents = [ATLAS, BOLT];
const ids = (body: string, authorAgentId: string | null = null) =>
  extractMentionedAgentIds({ body, agents, authorAgentId });

describe("issue mention wake", () => {
  it("wakes on a structured mention", () => {
    expect(ids(`hi [@Atlas](agent://${ATLAS.id})`)).toEqual([ATLAS.id]);
  });

  it("wakes on plain @Name, case-insensitive, on a word boundary", () => {
    expect(ids("@atlas please look")).toEqual([ATLAS.id]);
    expect(ids("ping @BOLT, thanks")).toEqual([BOLT.id]);
    expect(ids("@Atlasfoo and mail@Atlas")).toEqual([]);
  });

  it("ignores code blocks, inline code and quotes", () => {
    expect(ids("```\n@Atlas\n```")).toEqual([]);
    expect(ids("run `@Atlas` now")).toEqual([]);
    expect(ids("> @Atlas said so\nplain text")).toEqual([]);
    expect(ids(`\`\`\`\n[@Atlas](agent://${ATLAS.id})\n\`\`\`\n@Bolt`)).toEqual([BOLT.id]);
  });

  it("ignores self-mentions", () => {
    expect(ids("@Atlas @Bolt", ATLAS.id)).toEqual([BOLT.id]);
  });

  it("dedupes one agent mentioned several ways in one comment", () => {
    expect(ids(`@Atlas [@Atlas](agent://${ATLAS.id}) @atlas`)).toEqual([ATLAS.id]);
  });

  it("matches for the comment-reply grant", () => {
    expect(commentMentionsAgent("@Bolt do it", BOLT)).toBe(true);
    expect(commentMentionsAgent("`@Bolt`", BOLT)).toBe(false);
  });

});

describe("planMentionWakes", () => {
  const cto = { id: "11111111-1111-4111-8111-111111111111", name: "CTO" };
  const eng = { id: "22222222-2222-4222-8222-222222222222", name: "Engineer" };
  const agents = [cto, eng];
  const now = new Date("2026-12-11T12:00:00Z");
  const plan = (body: string, over: Partial<Parameters<typeof planMentionWakes>[0]> = {}) =>
    planMentionWakes({ issueId: "i1", authorAgentId: eng.id, body, agents, recentWakes: [], now, skipAgentId: eng.id, ...over });

  it("wakes a non-assignee", () => {
    expect(plan("@CTO please review")).toEqual({ wake: [cto.id], guardTripped: [] });
  });
  it("resolves plain and structured handle forms", () => {
    expect(plan(`@[CTO](agent://${cto.id}) look`).wake).toEqual([cto.id]);
  });
  it("is case-insensitive and punctuation-safe", () => {
    expect(plan("thanks @cto, merging").wake).toEqual([cto.id]);
  });
  it("never wakes the author", () => {
    expect(plan("@CTO note to self", { authorAgentId: cto.id, skipAgentId: eng.id }).wake).toEqual([]);
  });
  it("trips the loop guard after 4 wakes of the same agent on this issue in the last hour", () => {
    const recentWakes = [1, 2, 3, 4].map((m) => ({ agentId: cto.id, at: new Date(now.getTime() - m * 60_000) }));
    expect(plan("@CTO again", { recentWakes })).toEqual({ wake: [], guardTripped: [cto.id] });
    const old = recentWakes.map((w) => ({ ...w, at: new Date(w.at.getTime() - 3_600_000) }));
    expect(plan("@CTO again", { recentWakes: old }).wake).toEqual([cto.id]);
  });
  it("never caps the owner's mentions", () => {
    const recentWakes = [1, 2, 3, 4, 5].map((m) => ({ agentId: cto.id, at: new Date(now.getTime() - m * 60_000) }));
    expect(plan("@CTO from the owner", { authorAgentId: null, recentWakes }).wake).toEqual([cto.id]);
  });
});
