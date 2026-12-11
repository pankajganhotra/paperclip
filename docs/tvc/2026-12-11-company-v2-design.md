# TVC Company v2 — design (2026-12-11)

## Intent
Rebuild TVC's agent company as an always-on, autonomous software company that makes money, with good quality output, low token waste, and an owner who can pause everything at any moment. The old Paperclip company (Atlas era) is retired: it relied on outside timers that kept breaking (missed wakes, stuck holds) and routed everything through one CEO.

## Goals
- Three revenue lines, each its own department: **Freelance**, **SaaS ideas + websites**, **Apps** (Play Store; ads + in-app purchases).
- Hand-offs work inside Paperclip: an `@mention` wakes the mentioned agent and it starts work even when it is not the assignee; the delegating agent wakes when delegated work reports back; stuck hand-offs recover themselves.
- Runs 24/7 but stops at ~70% of each Claude account's usage window (leaves the owner room); auto-switches between the personal and team account; pauses itself when both are at the ceiling.
- Two owner switches: **Company** (Paperclip + all agents) and **Content** (Reelfarm engine + Brightwater autopilot + their LLM calls). Each: one button on the dashboard and one VM command.
- Agents know everything already given: TVC Brain is read before anything is asked of the owner.

## Non-goals
- Trading / AlphaBot (dropped: no edge after costs).
- Reelfarm content production as company work: Brightwater and the reel autopilot run outside the company. Reelfarm the *product* is maintained by the SaaS department.
- iOS publishing now (no Apple Developer account). Flutter code stays iOS-ready; buying the account is an owner money decision.
- Per-agent budgets (owner explicitly does not want them).

## Anti-goals (failure even if it "works")
- Agents waiting on the owner for anything outside the approval list below.
- Token burn with nothing shipped: busy-loops, heartbeats with no work, retries of the same failure.
- Fake success (the MOCK_SOCIAL lesson): every "done" needs evidence (URL, PR, store listing, sent proposal).
- A fork that drifts from upstream until updates are impossible.

## Constraints
- Runs on the Oracle VM (A1 4 OCPU / 24 GB, aarch64); nothing on the laptop.
- Keep from today: TVC Brain (vault repo, `20 Areas/TVC Brain/registry.yaml`, graphify maps, lessons, decisions) and **every secret** (Claude personal + team tokens, GitHub, Firebase, Vercel, GoDaddy, NVIDIA/Groq/OpenRouter/Cloudflare, Play service account, Drive OAuth, browser profile cookies, ...).
- Start fresh: new company, new agents, no old tickets. The old Paperclip DB is dumped to a file on the VM as a read-only archive (not loaded).
- GitHub Actions minutes are free only on public repos (billing blocked); tests run in CI or on the VM, never the laptop.
- Owner approval needed only for: spending money, owner-only logins/credentials, legal, deleting existing data. Standing approvals carry over (Sales outreach ≤15 new contacts/day on owner accounts; the published client offer).

## Approaches considered
- **A. Fresh real GitHub fork of `paperclipai/paperclip`, carry the 5 TVC patches as small commits, add new features on top — CHOSEN.** Upstream fixes arrive by a routine sync; our diff stays small. Cost: ~1 day re-applying and testing patches on the newer base.
- B. Keep the existing `paperclip-tvc-fork` (a copy without upstream history, 2 weeks stale). Fastest start, but every upstream update becomes a manual merge.
- C. Stock npm release + outside scripts/plugins (today). This is the fragile setup that kept breaking, and it can't change hand-off behaviour inside Paperclip.

## What gets built

### 1. The fork
- GitHub fork `pankajganhotra/paperclip` (or similar) of upstream `master`, public (free Actions).
- Re-apply from `paperclip-tvc-fork` as separate commits: mention wake incl. plain `@Name` (TVCA-561), wake delegator on report-back (TVCA-562), stale/blocked hand-off recovery (TVCA-563), capped/backed-off auto-retry (TVCA-556), runner redaction-overflow fix (TVCA-555). Drop any upstream now covers.
- **Hand-off upgrade:** a mention from any agent or the owner wakes the mentioned agent *on that issue* with the mention as its prompt, and it may act (comment, sub-ticket, code) without being assignee; the assignee stays the owner of the ticket. Loop guard (my call): at most N mention-wakes per issue per hour, and an agent's own mention never wakes itself. Replaces the `[mention-reply]` sub-ticket workaround.
- Builds for linux-arm64 on the VM; deploy = build + systemd restart.

### 2. Company switch and usage governor (in the fork)
- **Company switch:** a company-level "paused" flag. Off = no heartbeats, no wakes, no retries, running runs stopped; On = resume. Dashboard button + `tvc company on|off|status`. (Supersedes `/usr/local/bin/paperclip-switch`, which stops the service; the service itself stays up so the button works.)
- **Account switcher + ceiling:** reads live usage of both Claude tokens (same headers method as today's `tvc-llm-failover --status`); routes every Claude run to the account with the most room; when both ≥70% of the 5h window (or 7d window), sets the company to "paused for limit" and resumes when one drops below ~50%. Ceiling configurable in one place. Dashboard widget shows both accounts.
- Free-model fallback (NVIDIA etc.) is NOT used for quality work; allowed only for cheap chores if the builder finds a clear case.

### 3. Content switch
- `tvc content on|off|status` + dashboard button: stops/starts the things that spend LLM tokens or GPU quota: reelfarm-engine, Brightwater timers, kaggle bridge, reelfarm-sd. Posting already-made reels (reelfarm-cron-publish), sites, the render gateway and Drive migration jobs keep running (my call: posting costs no tokens).

### 4. Memory
- TVC Brain is the long-term memory: every agent's instructions say "check `tvc-brain find` / registry before searching or asking". Brain writes (new keys/decisions/lessons) go through `tvc-brain put`.
- **claude-mem** installed for the agents' Claude Code runs, per-agent session memory.
- Graphify code maps stay (6h timer), linked from agent instructions.
- No other plugins until a concrete gap shows up.

### 5. The new company
Departments (each lead reports to CEO):
- **Leadership:** CEO — weekly priorities across the 3 lines, reads results, kills what doesn't earn. Plans, does not relay.
- **Freelance:** Lead (finds gigs, writes proposals, client comms in drafts/standing-approval limits) + delivery done by Engineering.
- **Products (SaaS + websites):** Lead/PM — idea validation, specs, launches on thevibecoder.co.in subdomains; owns Reelfarm as a product.
- **Apps:** Lead/PM — Play Store apps, ASO, ads/IAP, updates to existing apps.
- **Engineering (shared):** Engineers + Reviewer/QA + Designer (Settle Up = design bar).
- **Operations:** DevOps/Ops — deploys, the switches, accounts, cost report, Brain upkeep.
Naming (owner decision 2026-12-07): role-title names with a one-line personality each, plus a **Root** agent (Operations) with access to everything.
Model per role: strongest model for CEO/leads/reviewer decisions, mid model for builders, small model for routine sweeps. Heartbeats only where there is recurring work; everything else wakes on assignment/mention.

### 6. Cutover
1. Dump old DB to `~/backups/paperclip-v1-<date>.dump`; keep the old instance dir read-only.
2. Export all secrets from the old instance (decrypt with its master key) into the new company's secret store; verify each by a cheap check where one exists.
3. Retire outside timers the fork replaces (mention-wake, unstick, llm-failover, sd-governor's Paperclip coupling, new-app-bridge if not needed).
4. Create departments/agents, instructions (Brain-first, approval list, evidence-for-done), then a first CEO planning ticket.

## Left to the builder
Exact fork name, agent names/personalities, which old helper timers survive, model IDs per role, the governor's exact thresholds and resume hysteresis, how claude-mem is wired into the agents' Claude Code config.
