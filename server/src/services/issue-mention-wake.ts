import { extractAgentMentionIds } from "@paperclipai/shared";

// TVC fork patch 3 (TVCA-561): @mention wakes, structured or plain "@Name".

export interface MentionableAgent {
  id: string;
  name: string;
}

const DEFAULT_MAX_AGENT_MENTION_WAKES_PER_ISSUE_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;

export function resolveMaxAgentMentionWakesPerIssueHour(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.PAPERCLIP_MENTION_WAKE_MAX_PER_ISSUE_HOUR);
  return Number.isInteger(raw) && raw >= 0 ? raw : DEFAULT_MAX_AGENT_MENTION_WAKES_PER_ISSUE_HOUR;
}

/** Drops fenced code, inline code and quoted lines, which never count as mentions. */
export function stripNonMentionText(markdown: string): string {
  return (markdown ?? "")
    .replace(/(^|\n)[ \t]*(```|~~~)[\s\S]*?(\n[ \t]*\2[^\n]*|$)/g, "$1")
    .replace(/`[^`\n]*`/g, "")
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentionsByName(text: string, name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  return new RegExp(`(?<![\\w@])@${escapeRegExp(trimmed)}(?!\\w)`, "i").test(text);
}

export function commentMentionsAgent(body: string, agent: MentionableAgent): boolean {
  const text = stripNonMentionText(body);
  return extractAgentMentionIds(text).includes(agent.id) || mentionsByName(text, agent.name);
}

/** Agent ids mentioned in body (one entry per agent), excluding the author. */
export function extractMentionedAgentIds(input: {
  body: string;
  agents: MentionableAgent[];
  authorAgentId?: string | null;
}): string[] {
  const text = stripNonMentionText(input.body);
  if (!text.includes("@") && !text.includes("agent://")) return [];
  const structured = new Set(extractAgentMentionIds(text));
  const ids: string[] = [];
  for (const agent of input.agents) {
    if (agent.id === input.authorAgentId) continue;
    if (structured.has(agent.id) || mentionsByName(text, agent.name)) ids.push(agent.id);
  }
  return ids;
}

/** Caps agent-authored mention wakes per issue per hour so agents cannot ping-pong forever. */
export function createMentionWakeLimiter(opts: { maxPerHour: number; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();
  return {
    tryAcquire(issueId: string, authorIsAgent: boolean): boolean {
      if (!authorIsAgent) return true;
      const t = now();
      const recent = (hits.get(issueId) ?? []).filter((at) => t - at < HOUR_MS);
      if (recent.length >= opts.maxPerHour) {
        hits.set(issueId, recent);
        return false;
      }
      recent.push(t);
      hits.set(issueId, recent);
      return true;
    },
  };
}
