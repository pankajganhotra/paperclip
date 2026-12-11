import { describe, expect, it } from "vitest";
import { probeClaudeUsage, usageFromHeaders } from "./claude-usage-probe.js";

describe("claude usage probe", () => {
  it("reads both windows from the unified rate-limit headers", () => {
    const h = new Headers({ "anthropic-ratelimit-unified-5h-utilization": "0.42", "anthropic-ratelimit-unified-7d-utilization": "0.9" });
    expect(usageFromHeaders(h)).toEqual({ h5: 0.42, d7: 0.9 });
  });
  it("a 429 still carries the headers", async () => {
    const res = new Response("", { status: 429, headers: { "anthropic-ratelimit-unified-5h-utilization": "1" } });
    expect(await probeClaudeUsage("t", async () => res)).toEqual({ h5: 1, d7: null });
  });
  it("a network failure is unknown, not limited", async () => {
    expect(await probeClaudeUsage("t", async () => { throw new Error("getaddrinfo EAI_AGAIN"); })).toEqual({ h5: null, d7: null });
  });
});
