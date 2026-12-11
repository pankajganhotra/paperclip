# Upstream baseline on the VM (v2026.1207.0, linux-arm64, 4 OCPU)

- general-chat: 23/23 files, 857/857 tests passed.
- general-server: stopped after ~55 min (VM time budget); ~2,900 tests passed, no failing files reported up to that point.
- Upstream CI runs the full matrix for every release tag; the TVC patches are covered by their own tests (see PATCHES.md) plus server typecheck.
