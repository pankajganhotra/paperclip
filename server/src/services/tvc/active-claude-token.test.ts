import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getActiveClaudeAccount, lastClaudeAccountSwitchAt, parseClaudeAccount, setActiveClaudeToken, type ClaudeTokenSecrets } from "./active-claude-token.js";

function fakeSecrets() {
  const rows = new Map<string, { id: string; name: string; description: string | null; versions: string[] }>();
  const add = (name: string, value: string) => rows.set(name, { id: `id-${name}`, name, description: null, versions: [value] });
  add("CLAUDE_TOKEN_PERSONAL", "tok-personal-SECRET");
  add("CLAUDE_TOKEN_TEAM", "tok-team-SECRET");
  add("CLAUDE_ACTIVE_TOKEN", "tok-personal-SECRET");
  const byId = (id: string) => [...rows.values()].find((r) => r.id === id)!;
  const calls: unknown[] = [];
  const secrets: ClaudeTokenSecrets = {
    getByName: async (_c, name) => rows.get(name) ?? null,
    resolveSecretValue: async (_c, id) => byId(id).versions.at(-1)!,
    rotate: async (id, input) => { calls.push(["rotate", id]); byId(id).versions.push(input.value); },
    update: async (id, patch) => { calls.push(["update", id, patch]); byId(id).description = patch.description; },
  };
  return { rows, secrets, calls };
}

describe("active Claude token", () => {
  it("switching to team makes CLAUDE_ACTIVE_TOKEN resolve to team's value, same secret id", async () => {
    const { rows, secrets } = fakeSecrets();
    const before = rows.get("CLAUDE_ACTIVE_TOKEN")!.id;
    const result = await setActiveClaudeToken(secrets, "c1", "team");
    const active = rows.get("CLAUDE_ACTIVE_TOKEN")!;
    expect(active.id).toBe(before);
    expect(await secrets.resolveSecretValue("c1", active.id, "latest")).toBe("tok-team-SECRET");
    expect(result).toBeUndefined();
    expect(await getActiveClaudeAccount(secrets, "c1")).toBe("team");
  });
  it("never puts a token value into what it records", async () => {
    const { secrets, calls } = fakeSecrets();
    await setActiveClaudeToken(secrets, "c1", "team");
    expect(JSON.stringify(calls)).not.toContain("SECRET");
  });
  it("reports unknown before any switch and fails clearly when a source secret is missing", async () => {
    const { rows, secrets } = fakeSecrets();
    expect(await getActiveClaudeAccount(secrets, "c1")).toBeNull();
    rows.delete("CLAUDE_TOKEN_TEAM");
    await expect(setActiveClaudeToken(secrets, "c1", "team")).rejects.toThrow("CLAUDE_TOKEN_TEAM is missing");
  });
});

describe("parseClaudeAccount", () => {
  it("accepts only the two account names", () => {
    expect(parseClaudeAccount("personal")).toBe("personal");
    expect(parseClaudeAccount("team")).toBe("team");
    for (const bad of ["", "Team", "auto", "personal ", null, undefined, 1, {}]) expect(parseClaudeAccount(bad)).toBeNull();
  });
});

describe("lastClaudeAccountSwitchAt", () => {
  it("returns the newest switch, and null when the history is missing or broken", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "tvc-hist-")), "h.json");
    process.env.TVC_ACCOUNT_HISTORY = file;
    try {
      expect(await lastClaudeAccountSwitchAt()).toBeNull();
      writeFileSync(file, "not json");
      expect(await lastClaudeAccountSwitchAt()).toBeNull();
      writeFileSync(file, JSON.stringify([{ at: "2026-12-18T18:11:22.858Z", account: "team" }, { at: "2026-12-18T20:21:22.950Z", account: "personal" }]));
      expect((await lastClaudeAccountSwitchAt())?.toISOString()).toBe("2026-12-18T20:21:22.950Z");
    } finally { delete process.env.TVC_ACCOUNT_HISTORY; }
  });
});
