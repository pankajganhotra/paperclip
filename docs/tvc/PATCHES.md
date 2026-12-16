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
