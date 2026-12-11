// TVC: live 5 h / 7 d utilization of a Claude subscription token, from the rate-limit headers
// of a 1-token Haiku call (same method as the old tvc-llm-failover). Failure = unknown, never "limited".
import type { AccountUsage } from "./claude-usage-governor.js";

const PREFIX = "anthropic-ratelimit-unified-";

export function usageFromHeaders(headers: Pick<Headers, "get">): AccountUsage {
  const read = (key: string) => {
    const raw = headers.get(PREFIX + key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  return { h5: read("5h-utilization"), d7: read("7d-utilization") };
}

export async function probeClaudeUsage(token: string, fetchImpl: typeof fetch = fetch): Promise<AccountUsage> {
  try {
    const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.TVC_USAGE_PROBE_MODEL ?? "claude-haiku-5-5",
        max_tokens: 1,
        system: "You are Claude Code, Anthropic's official CLI for Claude.",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    return usageFromHeaders(res.headers); // a limited token answers 429 but still sends the headers
  } catch {
    return { h5: null, d7: null };
  }
}
