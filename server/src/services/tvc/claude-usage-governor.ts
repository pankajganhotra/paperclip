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
  thresholds: GovernorThresholds;
  /** Owner switched the company On by hand (`tvc company on`): the caps never pause it, they only pick the account. */
  ownerOverride?: boolean;
  /** Free-model fallback is available: at the caps run light agents on free models instead of pausing the company. */
  freeFallback?: boolean;
  /** The free tier is engaged now. */
  freeTier?: boolean;
}

/** Weekly (7 d) is the main brake; the session (5 h) cap only stops a burst near the hard limit. */
export interface GovernorThresholds {
  weekly: { ceiling: number; resume: number };
  session: { ceiling: number; resume: number };
}

export interface GovernorDecision { switchTo?: ClaudeAccount; pause?: true; resume?: true; freeTier?: "on" | "off" }

export const GOVERNOR_PAUSE_REASON = "system";

/** Usage relative to a limit per window (>= 1 means at it); null when nothing is known (an outage is never a limit). */
export function accountLoad(u: AccountUsage, limit: { session: number; weekly: number }): number | null {
  const known = [[u.h5, limit.session], [u.d7, limit.weekly]]
    .filter((x): x is [number, number] => typeof x[0] === "number" && Number.isFinite(x[0]))
    .map(([v, l]) => v / l);
  return known.length ? Math.max(...known) : null;
}

export function decide(input: GovernorInput): GovernorDecision {
  const t = input.thresholds;
  const ceiling = { session: t.session.ceiling, weekly: t.weekly.ceiling };
  const resume = { session: t.session.resume, weekly: t.weekly.resume };
  const paused = input.companyStatus === "paused";
  const hysteresis = paused || !!input.freeTier; // resume levels apply while held back, so it does not flap
  const loads = CLAUDE_ACCOUNTS
    .map((account) => ({ account, load: accountLoad(input.usage[account], hysteresis ? resume : ceiling) }))
    .filter((x): x is { account: ClaudeAccount; load: number } => x.load !== null)
    .sort((a, b) => a.load - b.load);
  const best = loads[0];
  if (!best) return {};

  if (paused) {
    if (input.pauseReason !== GOVERNOR_PAUSE_REASON) return {};
    // Still capped, but free models can carry the light work: lift our own pause and engage the free tier.
    if (best.load > 1) return input.freeFallback ? { resume: true, freeTier: "on" } : {};
    return best.account === input.active ? { resume: true } : { resume: true, switchTo: best.account };
  }
  if (input.companyStatus !== "active") return {};

  if (input.freeTier) {
    // Free tier up: back to Claude once an account is under its resume level, or when the owner forces On.
    const back = input.ownerOverride || best.load <= 1;
    if (!back) return {};
    return best.account === input.active ? { freeTier: "off" } : { freeTier: "off", switchTo: best.account };
  }

  if (input.ownerOverride) {
    // Caps don't apply: keep running, and move off an account only at its real (100%) limit.
    const hard = CLAUDE_ACCOUNTS
      .map((account) => ({ account, load: accountLoad(input.usage[account], { session: 1, weekly: 1 }) }))
      .filter((x): x is { account: ClaudeAccount; load: number } => x.load !== null)
      .sort((a, b) => a.load - b.load);
    const activeLoad = hard.find((x) => x.account === input.active)?.load;
    return activeLoad !== undefined && activeLoad >= 1 && hard[0].account !== input.active && hard[0].load < 1
      ? { switchTo: hard[0].account } : {};
  }

  if (loads.length === CLAUDE_ACCOUNTS.length && best.load >= 1) return input.freeFallback ? { freeTier: "on" } : { pause: true };
  const activeLoad = loads.find((x) => x.account === input.active)?.load;
  if (activeLoad !== undefined && activeLoad >= 1 && best.account !== input.active && best.load < 1) {
    return { switchTo: best.account };
  }
  return {};
}

export function readGovernorThresholds(env: NodeJS.ProcessEnv = process.env): GovernorThresholds {
  const pct = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n / 100 : fallback;
  };
  return {
    weekly: { ceiling: pct(env.TVC_USAGE_WEEKLY_CEILING, 0.7), resume: pct(env.TVC_USAGE_WEEKLY_RESUME, 0.65) },
    session: { ceiling: pct(env.TVC_USAGE_SESSION_CEILING, 0.9), resume: pct(env.TVC_USAGE_SESSION_RESUME, 0.6) },
  };
}
