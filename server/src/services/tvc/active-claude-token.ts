// TVC: every Claude agent binds CLAUDE_CODE_OAUTH_TOKEN to the company secret CLAUDE_ACTIVE_TOKEN
// ("latest" version). Switching accounts rotates that one secret, so no agent config is touched.
import type { ClaudeAccount } from "./claude-usage-governor.js";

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
