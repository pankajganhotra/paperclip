# TVC patches on top of upstream

Base: upstream release tag `v2026.1207.0` (`89c6e38ad`). Each line is one commit on branch `tvc`.
To sync: rebase `tvc` onto the next upstream release tag, then `scripts/tvc/build.sh` (it fetches the
matching prebuilt Runner from npm, so the tag must be a published release).

| Id | Purpose | Upstream status |
|----|---------|-----------------|
| TVCA-555 | Runner redaction overflow → truncated preview | **Dropped**: upstream now fits redacted display to its bounds (`fit_redacted_display_to_length_bounds`) |
| TVCA-556 | Capped, switchable auto-retry with optional backoff (`PAPERCLIP_AUTO_RETRY_MAX`, `_ENABLED`, `_BACKOFF=2,8,30`) and a history comment at the cap | none |
| TVCA-561 | `@mention` (structured or plain `@Name`) wakes any agent onto the issue | none |
| TVCA-561+ | Per-agent mention loop guard: 4 agent-authored wakes per agent per issue per hour, one notice when tripped | none |
| TVCA-562 | Wake the delegating agent when a delegated task reports back | none |
| TVCA-563 | Stale/blocked hand-off recovery in core | none |
| TVC | Single `CLAUDE_ACTIVE_TOKEN` secret all Claude agents bind | none |
| TVC | Claude usage governor: switch account at 70 %, pause company when both are there, resume at 50 % | none |
| TVC | `scripts/tvc/`: `build.sh` (arm64, no Rust/C toolchain), `tvc` owner switches CLI | n/a |

Build notes: `@paperclipai/tailscale-https-broker` is skipped (needs a C compiler; unused here).

Known upstream test status at the base tag on the VM: see `docs/tvc/BASELINE.md`.
- 2026-12-16: agent stop check rebuilds a missing `native.local_process_stopped` from the run's own launch identity when that exact process is provably gone (Engineer was stuck in `pausing` / `native_stop_unproven` after status-decision-committer `release_run_resources` cleared the pid without the receipt). `tvc status` prints agents held over 30 min in a lifecycle transition.
- 2026-12-17 (TVC-60): token-based usage and budgets. Every 5 min `server/src/services/tvc/token-budget-loop.ts` totals this week's cost_events tokens (input, output, cache read, cache write) per agent, ticket and Claude account (account = switch history in `~/.tvc/claude-account-history.json`, by run start), prices them at Claude list price (`token-usage.ts`), writes `~/.tvc/token-usage.json` and serves it at `GET /companies/:id/tvc/token-usage`. Budgets in `~/.tvc/token-budgets.json` (defaults 150M/agent, 60M/ticket per week, overrides by agent id / ticket identifier); warn on the ticket at 80 %, at 100 % pause that agent (own lifecycle hold `tvc_token_budget`, so a manual pause is never lifted) unless it has an open critical ticket; a ticket over budget holds only its current assignee while the ticket is open; resume Monday 00:00 UTC or when raised. `tvc tokens` and `tvc status` show it. The % governor stays the outer limit.
- 2026-12-22: Claude runs hard-link skill files from the shared bundle store instead of copying them (24 GB of copies filled the VM disk). `runtime-context-materializer.ts` `shareFiles`, used only by the ACPX Claude path; Codex homes still copy because their archive checks reject linked files. `build.sh` rebuilds the provider bundles so the change reaches the live runner.
