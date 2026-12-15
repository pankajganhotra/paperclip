// TVC: the owner picks which Claude account the agents use. The usage governor still moves off an
// account once it reaches the ceiling, so picking an exhausted account only lasts until its next tick.
import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { secretService } from "../services/secrets.js";
import { getActiveClaudeAccount, parseClaudeAccount, setActiveClaudeToken } from "../services/tvc/active-claude-token.js";
import { assertBoard, assertCompanyAccess } from "./authz.js";

export function tvcClaudeAccountRoutes(db: Db) {
  const router = Router();
  const secrets = secretService(db);

  router.get("/companies/:companyId/tvc/claude-account", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertBoard(req);
    assertCompanyAccess(req, companyId);
    res.json({ active: (await getActiveClaudeAccount(secrets, companyId)) ?? "personal" });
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
    res.json({ active: account });
  });

  return router;
}
