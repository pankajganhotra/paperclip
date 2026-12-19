// TVC: the owner picks which Claude account the agents use. The usage governor still moves off an
// account once it reaches the ceiling, so picking an exhausted account only lasts until its next tick.
import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { secretService } from "../services/secrets.js";
import { getActiveClaudeAccount, parseClaudeAccount, setActiveClaudeToken } from "../services/tvc/active-claude-token.js";
import { readFile } from "node:fs/promises";
import { USAGE_FILE, recordAccountSwitch } from "../services/tvc/token-budget-loop.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { releaseProviderLimitWaits } from "../services/heartbeat/provider-limit-wait.js";

export function tvcClaudeAccountRoutes(db: Db) {
  const router = Router();
  const secrets = secretService(db);

  router.get("/companies/:companyId/tvc/claude-account", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    res.json({ active: (await getActiveClaudeAccount(secrets, companyId)) ?? "personal" });
  });

  // Token usage and budgets for this week (snapshot written every 5 min by the token budget loop).
  router.get("/companies/:companyId/tvc/token-usage", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    try {
      const snap = JSON.parse(await readFile(USAGE_FILE(), "utf8"));
      res.json({ at: snap.at, budgets: snap.budgets, ...(snap.companies?.[companyId] ?? {}) });
    } catch {
      res.status(404).json({ error: "no token usage snapshot yet" });
    }
  });

  router.put("/companies/:companyId/tvc/claude-account", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    const account = parseClaudeAccount(req.body?.account);
    if (!account) {
      res.status(400).json({ error: "account must be personal or team" });
      return;
    }
    await setActiveClaudeToken(secrets, companyId, account);
    await recordAccountSwitch(account);
    await releaseProviderLimitWaits(db, { companyId, reason: "ai_connection_changed" });
    res.json({ active: account });
  });

  return router;
}
