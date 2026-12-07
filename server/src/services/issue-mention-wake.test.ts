import { describe, expect, it } from "vitest";
import {
  commentMentionsAgent,
  createMentionWakeLimiter,
  extractMentionedAgentIds,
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

  it("caps agent-authored wakes per issue per hour, never humans", () => {
    let t = 0;
    const limiter = createMentionWakeLimiter({ maxPerHour: 2, now: () => t });
    expect(limiter.tryAcquire("i1", true)).toBe(true);
    expect(limiter.tryAcquire("i1", true)).toBe(true);
    expect(limiter.tryAcquire("i1", true)).toBe(false);
    expect(limiter.tryAcquire("i1", false)).toBe(true);
    expect(limiter.tryAcquire("i2", true)).toBe(true);
    t = 61 * 60 * 1000;
    expect(limiter.tryAcquire("i1", true)).toBe(true);
  });
});
