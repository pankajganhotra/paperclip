import { extractAgentMentionIds } from "@paperclipai/shared";

// TVC fork patch 3 (TVCA-561): @mention wakes, structured or plain "@Name".

export interface MentionableAgent {
  id: string;
  name: string;
}

export const MENTION_WAKES_PER_ISSUE_PER_HOUR = 4;
const HOUR_MS = 60 * 60 * 1000;

export function resolveMaxAgentMentionWakesPerIssueHour(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.PAPERCLIP_MENTION_WAKE_MAX_PER_ISSUE_HOUR);
  return Number.isInteger(raw) && raw >= 0 ? raw : MENTION_WAKES_PER_ISSUE_PER_HOUR;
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


/**
 * Who to wake for a comment's mentions. Any mentioned agent is woken onto the issue (it need not be
 * the assignee; the assignee is skipped because the comment already wakes it). An agent never wakes
 * itself. Agent-authored mentions are capped per mentioned agent per issue per hour; the owner's are not.
 * `recentWakes` are this issue's mention wakes.
 */
export function planMentionWakes(input: {
  issueId: string;
  authorAgentId: string | null;
  body: string;
  agents: MentionableAgent[];
  recentWakes: { agentId: string; at: Date }[];
  now: Date;
  skipAgentId?: string | null;
  maxPerHour?: number;
}): { wake: string[]; guardTripped: string[] } {
  const max = input.maxPerHour ?? MENTION_WAKES_PER_ISSUE_PER_HOUR;
  const since = input.now.getTime() - HOUR_MS;
  const wake: string[] = [];
  const guardTripped: string[] = [];
  for (const agentId of extractMentionedAgentIds(input)) {
    if (agentId === input.skipAgentId) continue;
    const recent = input.recentWakes.filter((w) => w.agentId === agentId && w.at.getTime() > since).length;
    if (input.authorAgentId !== null && recent >= max) guardTripped.push(agentId);
    else wake.push(agentId);
  }
  return { wake, guardTripped };
}
