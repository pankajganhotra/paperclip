// TVC: every Claude agent binds CLAUDE_CODE_OAUTH_TOKEN to the company secret CLAUDE_ACTIVE_TOKEN
// ("latest" version). Switching accounts rotates that one secret, so no agent config is touched.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ClaudeAccount } from "./claude-usage-governor.js";

/** Every Claude account switch (governor tick or owner pick), oldest first. */
export const ACCOUNT_HISTORY_FILE = () => process.env.TVC_ACCOUNT_HISTORY ?? path.join(process.env.TVC_HOME ?? path.join(homedir(), ".tvc"), "claude-account-history.json");

/** When the active Claude account last changed; null when no switch is recorded. */
export async function lastClaudeAccountSwitchAt(): Promise<Date | null> {
  try {
    const last = (JSON.parse(await readFile(ACCOUNT_HISTORY_FILE(), "utf8")) as { at?: string }[]).at(-1)?.at;
    const at = last ? new Date(last) : null;
    return at && Number.isFinite(at.getTime()) ? at : null;
  } catch { return null; }
}

export const CLAUDE_ACTIVE_TOKEN = "CLAUDE_ACTIVE_TOKEN";
export const CLAUDE_ACCOUNT_SECRET: Record<ClaudeAccount, string> = {
  personal: "CLAUDE_TOKEN_PERSONAL",
  team: "CLAUDE_TOKEN_TEAM",
};
const ACTIVE_MARK = /^active: (personal|team)$/;

/** The subset of secretService(db) this module uses. */
export interface ClaudeTokenSecrets {
  getByName(companyId: string, name: string): Promise<{ id: string; description?: string | null } | null>;
  resolveSecretValue(companyId: string, secretId: string, version: number | "latest"): Promise<string>;
  rotate(secretId: string, input: { value: string }): Promise<unknown>;
  update(secretId: string, patch: { description: string }): Promise<unknown>;
}

async function requireSecret(secrets: ClaudeTokenSecrets, companyId: string, name: string) {
  const found = await secrets.getByName(companyId, name);
  if (!found) throw new Error(`company secret ${name} is missing`);
  return found;
}

export async function setActiveClaudeToken(
  secrets: ClaudeTokenSecrets,
  companyId: string,
  account: ClaudeAccount,
): Promise<void> {
  const source = await requireSecret(secrets, companyId, CLAUDE_ACCOUNT_SECRET[account]);
  const active = await requireSecret(secrets, companyId, CLAUDE_ACTIVE_TOKEN);
  const value = await secrets.resolveSecretValue(companyId, source.id, "latest");
  await secrets.rotate(active.id, { value });
  await secrets.update(active.id, { description: `active: ${account}` });
}

export async function getActiveClaudeAccount(
  secrets: ClaudeTokenSecrets,
  companyId: string,
): Promise<ClaudeAccount | null> {
  const active = await secrets.getByName(companyId, CLAUDE_ACTIVE_TOKEN);
  const match = ACTIVE_MARK.exec(active?.description?.trim() ?? "");
  return match ? (match[1] as ClaudeAccount) : null;
}

export function parseClaudeAccount(value: unknown): ClaudeAccount | null {
  return value === "personal" || value === "team" ? value : null;
}
