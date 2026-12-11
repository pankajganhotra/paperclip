# TVC Company v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the old Paperclip company with a fresh, department-organized TVC company running on a real fork of upstream Paperclip, with in-core hand-offs, a Claude usage governor + account switcher, and two owner switches (Company, Content).

**Architecture:** Fork `paperclipai/paperclip`, re-apply the 5 TVC patches as small commits, add one governor service and one `tvc` CLI. The Company switch reuses upstream company pause (`companies.status = 'paused'`, `PAUSE_REASONS`); the account switcher rewrites the value of ONE company secret (`CLAUDE_ACTIVE_TOKEN`) that every Claude agent binds, so no agent config is ever PATCHed. Dashboard buttons live in a small plugin (pattern: existing `tvc-claude-token` plugin). New company in a new Postgres database; old DB archived to a dump.

**Tech Stack:** TypeScript (pnpm monorepo, vitest), Postgres 18 (system, VM), systemd, bash, Paperclip plugin SDK.

**Spec:** vault `10 Projects/TVC Company v2 design.md` (copied into the fork at `docs/tvc/2026-12-11-company-v2-design.md` in Task 1).

## Global Constraints
- Everything runs on the Oracle VM `ubuntu@130.210.56.134` as user `user` (`sudo -n -u user`); nothing on the laptop.
- Keep every secret; never print a secret value to logs, chat, tickets or commits.
- Usage ceiling: pause at **70%** of either the 5h or 7d window on BOTH Claude accounts; resume when the best account is **≤50%**. Value lives in one place (`TVC_USAGE_CEILING`, `TVC_USAGE_RESUME`).
- No per-agent budgets.
- Owner-approval list (only these block on the owner): spending money, owner-only logins/credentials, legal, deleting existing data.
- Content Off stops only: reelfarm-engine, brightwater-driver timers, reelfarm-kaggle-bridge, reelfarm-sd. It never stops reelfarm-cron-publish, sites, render gateway, Drive migration.
- Fork is public (free Actions); our diff stays as small, separate commits on top of upstream `master`.

## Review Focus
1. Owner presses Company Off while a run is mid-tool-call → the run stops within ~30 s and is not auto-retried after On (pinned in Task 6).
2. Both Claude accounts at ceiling, then one window resets → company resumes by itself, and a manual Off is never overridden by the governor (Task 5).
3. Two agents mention each other back and forth → at most `MENTION_WAKES_PER_ISSUE_PER_HOUR = 4` wakes, then a single comment saying the guard tripped (Task 3).
4. A token probe fails (network/DNS outage, the Dec 4 lesson) → treated as "unknown", never as "limited"; no pause, no switch (Task 5).
5. Old timers left running after cutover act on the new company → all retired in Task 8 and checked by `systemctl --user list-timers`.

---

### Task 1: Fork, archive, baseline

**Files:**
- Create: `docs/tvc/2026-12-11-company-v2-design.md`, `docs/tvc/2026-12-11-company-v2-plan.md`, `docs/tvc/PATCHES.md` (one line per TVC commit: id, purpose, upstream status)

- [ ] **Step 1:** Archive the old company: `pg_dump -Fc` of the live Paperclip DB to `/home/user/backups/paperclip-v1-2026-12-11.dump` (0600). Check: `pg_restore -l` lists tables.
- [ ] **Step 2:** `gh repo fork paperclipai/paperclip --clone=false --fork-name paperclip` → `pankajganhotra/paperclip` (public). Clone to `/home/user/Projects/paperclip-v2`, add remote `upstream`.
- [ ] **Step 3:** `pnpm install && pnpm build && pnpm test:run:general` on arm64. Expected: green baseline (record any upstream-failing tests in `docs/tvc/PATCHES.md` as "known upstream").
- [ ] **Step 4:** Add the design + this plan under `docs/tvc/`, commit `docs(tvc): company v2 design and plan`.

### Task 2: Carry the runner, retry, delegator and stale-hand-off patches

**Files (re-apply from `/home/user/Projects/paperclip-tvc-fork`):**
- TVCA-555: runner redaction-overflow → truncated preview (runner package; find by `git show` of that commit, exclude its unrelated `.agents/skills/*` additions)
- TVCA-556: `server/src/services/native-runtime/auto-retry-policy.ts` (+ `native-replacement-evidence.ts`, `native-safe-replacement.ts`)
- TVCA-562: `server/src/services/issue-delegator-wake.ts`, hook in `server/src/routes/issues.ts`
- TVCA-563: `server/src/services/recovery/stale-handoff-plan.ts`, `stale-handoff-recovery.ts`, registration in `recovery/service.ts`
- Tests: each patch's own `*.test.ts` from the old fork

- [ ] **Step 1:** For each patch, oldest first: `git cherry-pick -x <sha>` (or `git format-patch` + `git am -3`); resolve conflicts against current upstream.
- [ ] **Step 2:** Run that patch's tests (`pnpm vitest run <test file>`). Expected: PASS. If upstream already covers a patch, drop it and note it in PATCHES.md.
- [ ] **Step 3:** One commit per patch, message `tvc: <purpose> (TVCA-xxx)`.

### Task 3: Mention hand-off — any agent can be woken onto any issue

**Files:**
- Modify: `server/src/services/issue-mention-wake.ts` (from TVCA-561), `server/src/routes/issues.ts`, `server/src/services/authorization.ts`
- Test: `server/src/services/issue-mention-wake.test.ts`

**Interfaces:**
- Produces: `planMentionWakes(input: { issueId: string; authorAgentId: string | null; body: string; agents: {id: string; name: string}[]; recentWakes: {agentId: string; at: Date}[]; now: Date }): { wake: {agentId: string; prompt: string}[]; guardTripped: string[] }`
- Constant: `MENTION_WAKES_PER_ISSUE_PER_HOUR = 4`

- [ ] **Step 1: Failing tests**
  - `wakes non-assignee`: body "@CTO please review" on an issue assigned to Engineer → `wake = [{agentId: cto, prompt: contains "please review" and the issue id}]`
  - `plain and handle forms`: "@CTO" and "@[CTO](agent://<id>)" both resolve
  - `never wakes self`: author CTO mentions "@CTO" → `wake = []`
  - `loop guard`: 4 wakes of CTO on this issue in the last hour → `wake = []`, `guardTripped = [cto]`
  - `case-insensitive, punctuation-safe`: "@cto," resolves
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement `planMentionWakes` (pure); route calls it after a comment is saved, enqueues each wake as an issue-scoped wakeup for that agent (assignee unchanged), and posts one system comment per tripped guard. Authorization: a woken non-assignee may comment, create sub-issues and push branches on that issue; it may not reassign or close it.
- [ ] **Step 4:** Run, expect PASS; `pnpm typecheck`.
- [ ] **Step 5:** Commit `tvc: mention wakes any agent onto the issue, with loop guard (TVCA-561+)`.

### Task 4: One active Claude token secret

**Files:**
- Create: `server/src/services/tvc/active-claude-token.ts`
- Test: `server/src/services/tvc/active-claude-token.test.ts`

**Interfaces:**
- Produces: `setActiveClaudeToken(db: Db, companyId: string, account: "personal" | "team"): Promise<void>` — copies the value of company secret `CLAUDE_TOKEN_PERSONAL` or `CLAUDE_TOKEN_TEAM` into secret `CLAUDE_ACTIVE_TOKEN` via the existing `secrets.ts` service (new version, same id); records `activeAccount` in company metadata/kv.
- Produces: `getActiveClaudeAccount(db: Db, companyId: string): Promise<"personal" | "team" | null>`

- [ ] **Step 1: Failing tests:** switching to team makes the resolved value of `CLAUDE_ACTIVE_TOKEN` equal team's; secret id unchanged; no value appears in the returned object or activity log.
- [ ] **Step 2:** Run, FAIL. **Step 3:** Implement with `secrets.ts` APIs. **Step 4:** PASS. **Step 5:** Commit `tvc: single active Claude token secret`.

### Task 5: Usage governor (account switch + ceiling pause)

**Files:**
- Create: `server/src/services/tvc/claude-usage-governor.ts` (pure decision), `server/src/services/tvc/claude-usage-probe.ts` (1-token Haiku call, reads `anthropic-ratelimit-unified-5h-utilization` / `-7d-utilization` headers — same method as `~/.local/bin/tvc-llm-failover --status`), registration in the existing scheduled-work loop (`server/src/services/scheduled-work.ts`), every 5 min
- Test: `server/src/services/tvc/claude-usage-governor.test.ts`

**Interfaces:**
- Consumes: `setActiveClaudeToken`, `getActiveClaudeAccount` (Task 4); company PATCH status via `companies.ts` (pause reason `"system"`, `pausedBy: "tvc-usage-governor"` marker in metadata)
- Produces: `decide(input: { usage: Record<"personal"|"team", {h5: number|null; d7: number|null}>; active: "personal"|"team"; companyStatus: "active"|"paused"; pausedBy: "owner"|"tvc-usage-governor"|null; ceiling: number; resume: number }): { switchTo?: "personal"|"team"; pause?: true; resume?: true }`

- [ ] **Step 1: Failing tests**
  - active personal 72%, team 30% → `switchTo: "team"`
  - both ≥70% (either window) → `pause: true`
  - paused by governor, team drops to 45% → `resume: true, switchTo: "team"`
  - paused by owner, both 10% → `{}` (never overrides manual Off)
  - probe null (outage) for both → `{}`; for one → only the known account is considered for switching, never pause
- [ ] **Step 2:** FAIL. **Step 3:** Implement `decide` + wiring (env `TVC_USAGE_CEILING=70`, `TVC_USAGE_RESUME=50`). **Step 4:** PASS + typecheck. **Step 5:** Commit `tvc: Claude usage governor`.

### Task 6: `tvc` CLI — company and content switches

**Files:**
- Create: `/home/user/.local/bin/tvc` (bash; installed by `scripts/tvc/install.sh` in the fork), `scripts/tvc/tvc` (source)
- Test: `scripts/tvc/tvc.test.sh` (runs with `TVC_DRY_RUN=1`, asserts the exact commands/API calls printed)

**Interfaces:**
- `tvc company on|off|status` → PATCH `/api/companies/$COMPANY_ID` `{status: "active"|"paused", pauseReason: "manual"}` with board key `~/.tvc/board-key`; Off sets metadata `pausedBy: "owner"`.
- `tvc content on|off|status` → start/stop: system `reelfarm-engine.service` (sudo rule exists), ubuntu user units `brightwater-driver.timer`, `brightwater-driver-stop.timer`, `reelfarm-kaggle-bridge.service`, docker `reelfarm-sd` (via `sudo -n -u ubuntu`).
- `tvc status` → both + both accounts' usage.

- [ ] **Step 1:** Write `tvc.test.sh` asserting dry-run output for each subcommand, including that `content off` never mentions `reelfarm-cron-publish`. **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Live check after Task 7: `tvc company off` → a running agent run ends within 30 s (`/api/companies/:id/agents` shows none running); `tvc company on` → no auto-retry of the stopped run. **Step 6:** Commit; remove `/usr/local/bin/paperclip-switch` after Task 7 cutover.

### Task 7: Deploy the fork on the VM (new DB, same port)

**Files:**
- Modify: `/etc/systemd/system/paperclip.service` (ExecStart → fork build in `/home/user/Projects/paperclip-v2`; data dir `/home/user/.paperclip-v2`; keep `UMask=0022`, memory caps, `EnvironmentFile` path updated)
- Postgres: new database `paperclip_v2`, role `paperclip` owns all tables (lesson: fix-owner)

- [ ] **Step 1:** `pnpm build` (server+cli+ui) on VM; `createdb -O paperclip paperclip_v2`.
- [ ] **Step 2:** Start once in setup mode; owner signs up + claims board via the run.log URL (owner action, 1 min); create board key into `~/.tvc/board-key` (0600).
- [ ] **Step 3:** Check: `curl -s 127.0.0.1:3100/api/health` 200; `https://paperclip.thevibecoder.co.in` loads via Caddy.

### Task 8: Secrets + retire old timers

- [ ] **Step 1:** Export old secrets: script `scripts/tvc/export-v1-secrets.ts` decrypts the old instance's secrets with its master key into `/home/user/.tvc/v1-secrets.json` (0600, names + values, never logged). Plus plain env from `~/.paperclip/instances/default/agent-plain-env.json` and `.env`.
- [ ] **Step 2:** Import into the new company via the secrets API; create `CLAUDE_TOKEN_PERSONAL`, `CLAUDE_TOKEN_TEAM`, `CLAUDE_ACTIVE_TOKEN`. Verify each with its cheap check from TVC Brain registry (`tvc-brain-check`); list results by name only. Then `shred -u` the export file.
- [ ] **Step 3:** Disable + remove units the fork replaces: `paperclip-mention-wake`, `paperclip-unstick`, `tvc-llm-failover`, `tvc-new-app-bridge`, `paperclip-staging`; make `sd-governor` stop calling Paperclip (or remove it; content switch covers it). Keep: `tvc-vault-sync`, `tvc-graphify`, `tvc-brain-check-*`. Check `systemctl --user list-timers`.

### Task 9: Memory + plugins

- [ ] **Step 1:** Install claude-mem for user `user`'s Claude Code (agents' runs) per its README; confirm a test agent run writes a memory entry and a second run can recall it.
- [ ] **Step 2:** Dashboard plugin `plugins/tvc-switches` (copy structure of `/home/user/Projects/paperclip-tvc/plugins/tvc-claude-token`): widget with Company On/Off, Content On/Off (worker runs `tvc ...`), both accounts' 5h/7d bars and the active account. Check in the UI: buttons flip `tvc status`.

### Task 10: The new company

**Files:**
- Create: `docs/tvc/company/agents/<role>/AGENTS.md` (source of truth, uploaded via `PUT /agents/:id/instructions-bundle/file`), `docs/tvc/company/shared-rules.md` (included in every AGENTS.md)

- [ ] **Step 1:** `shared-rules.md`: Brain-first (`tvc-brain find` before searching/asking; `tvc-brain put` for new facts), the owner-approval list, evidence-for-done (URL/PR/listing/sent proposal), mention hand-off etiquette, tests in CI or VM never laptop, one heavy job at a time.
- [ ] **Step 2:** Create agents (role-title names, one-line personality each), all binding `CLAUDE_ACTIVE_TOKEN` + role-scoped secrets:
  - Leadership: **CEO** (opus) — weekly priorities, kills what doesn't earn
  - Freelance: **Freelance Lead** (sonnet)
  - Products: **Product Lead** (opus) — SaaS + websites, owns Reelfarm product
  - Apps: **Apps Lead** (sonnet) — Play Store, ASO, ads/IAP; keeps Flutter apps iOS-ready (no iOS publishing until owner buys the Apple account)
  - Engineering: **Engineer** ×2 (sonnet), **Reviewer** (opus), **Designer** (sonnet)
  - Operations: **Root** (sonnet, all secrets) — deploys, switches, accounts, Brain upkeep
  Heartbeats: CEO daily, Freelance Lead every 6 h, Root daily; others wake on assignment/mention only.
- [ ] **Step 3:** First ticket to CEO: "Plan week 1 across Freelance, Products, Apps from TVC Brain; create department tickets." Check: within 1 h, department tickets exist and at least one cross-department mention hand-off happened.
- [ ] **Step 4:** Update vault `20 Areas/TVC Brain` (new company id, agent ids, switch commands) and memory; commit docs.
