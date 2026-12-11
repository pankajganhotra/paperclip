// TVC: decides account switches and ceiling pauses from both Claude accounts' usage.
// Pure: the loop in usage-governor-loop.ts applies the decision.

export type ClaudeAccount = "personal" | "team";
export const CLAUDE_ACCOUNTS: readonly ClaudeAccount[] = ["personal", "team"];

/** Utilization of the 5 h and 7 d windows as fractions (0..1); null = probe failed (unknown). */
export interface AccountUsage { h5: number | null; d7: number | null }

export interface GovernorInput {
  usage: Record<ClaudeAccount, AccountUsage>;
  active: ClaudeAccount;
  companyStatus: string;
  /** companies.pause_reason; the governor only ever pauses with, and lifts, "system". */
  pauseReason: string | null;
  ceiling: number;
  resume: number;
}

export interface GovernorDecision { switchTo?: ClaudeAccount; pause?: true; resume?: true }

export const GOVERNOR_PAUSE_REASON = "system";

/** Highest known window, or null when nothing is known (an outage is never a limit). */
export function accountLoad(u: AccountUsage): number | null {
  const known = [u.h5, u.d7].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  return known.length ? Math.max(...known) : null;
}

export function decide(input: GovernorInput): GovernorDecision {
  const loads = CLAUDE_ACCOUNTS
    .map((account) => ({ account, load: accountLoad(input.usage[account]) }))
    .filter((x): x is { account: ClaudeAccount; load: number } => x.load !== null)
    .sort((a, b) => a.load - b.load);
  const best = loads[0];
  if (!best) return {};

  if (input.companyStatus === "paused") {
    if (input.pauseReason !== GOVERNOR_PAUSE_REASON || best.load > input.resume) return {};
    return best.account === input.active ? { resume: true } : { resume: true, switchTo: best.account };
  }
  if (input.companyStatus !== "active") return {};

  if (loads.length === CLAUDE_ACCOUNTS.length && best.load >= input.ceiling) return { pause: true };
  const activeLoad = loads.find((x) => x.account === input.active)?.load;
  if (activeLoad !== undefined && activeLoad >= input.ceiling && best.account !== input.active && best.load < input.ceiling) {
    return { switchTo: best.account };
  }
  return {};
}

export function readGovernorThresholds(env: NodeJS.ProcessEnv = process.env): { ceiling: number; resume: number } {
  const pct = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n / 100 : fallback;
  };
  return { ceiling: pct(env.TVC_USAGE_CEILING, 0.7), resume: pct(env.TVC_USAGE_RESUME, 0.5) };
}
