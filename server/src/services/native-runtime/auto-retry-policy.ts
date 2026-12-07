/**
 * Capped automatic retry of failed native runs (TVC fork patch 2).
 * PAPERCLIP_AUTO_RETRY_ENABLED=false switches it off; PAPERCLIP_AUTO_RETRY_MAX sets the cap (default 3);
 * PAPERCLIP_AUTO_RETRY_BACKOFF=2,8,30 waits that many minutes before each retry (unset = retry at once, as upstream).
 */
export interface AutoRetryPolicy {
  enabled: boolean;
  maxAttempts: number;
}

export function autoRetryPolicy(env: NodeJS.ProcessEnv = process.env): AutoRetryPolicy {
  const flag = env.PAPERCLIP_AUTO_RETRY_ENABLED?.trim().toLowerCase();
  const max = Number.parseInt(env.PAPERCLIP_AUTO_RETRY_MAX ?? "", 10);
  return {
    enabled: !(flag === "false" || flag === "0" || flag === "off"),
    maxAttempts: Number.isInteger(max) && max >= 0 ? max : 3,
  };
}

function backoffMinutes(env: NodeJS.ProcessEnv): number[] {
  return (env.PAPERCLIP_AUTO_RETRY_BACKOFF ?? "").split(",").map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v) && v >= 0 && String(v) !== "");
}

/** Wait before retrying after `attempt` failed attempts (attempt >= 1); the last step repeats. 0 when unset. */
export function autoRetryBackoffMs(attempt: number, env: NodeJS.ProcessEnv = process.env): number {
  const steps = backoffMinutes(env);
  if (!steps.length) return 0;
  const i = Math.min(Math.max(attempt, 1), steps.length) - 1;
  return steps[i]! * 60_000;
}

export function autoRetryDue(attempt: number, failedAt: Date | null, now: Date, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!failedAt) return true;
  return now.getTime() - failedAt.getTime() >= autoRetryBackoffMs(attempt, env);
}

export function autoRetryHistoryComment(
  attempts: number,
  failedAt: Date | null,
  failureCode: string,
): string {
  const waits = backoffMinutes(process.env).slice(0, Math.max(attempts - 1, 0)).join(", ");
  return [
    `Automatic retry stopped after ${attempts} attempt${attempts === 1 ? "" : "s"} (cause: \`${failureCode}\`).`,
    waits ? `Backoff between attempts: ${waits} min.` : "",
    failedAt ? `Last failure: ${failedAt.toISOString()}.` : "",
    "The board recovery hold stays in place; use Try again after inspecting the original failure.",
  ].filter(Boolean).join("\n");
}
