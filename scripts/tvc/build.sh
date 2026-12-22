#!/usr/bin/env bash
# TVC build for linux-arm64 without a Rust/C toolchain:
# the Runner (Rust) is taken prebuilt from the npm release matching our upstream tag.
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG=$(git describe --tags --match "v20*" --exclude "*-*" --abbrev=0)   # e.g. v2026.1207.0
VER=${TAG#v}
CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/pc-vendor/$VER
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
pnpm install --frozen-lockfile
if [ ! -d "$CACHE/package/dist/vendor/paperclip-runner/bin" ]; then
  mkdir -p "$CACHE" && (cd "$CACHE" && npm pack -q "@paperclipai/server@$VER" >/dev/null \
    && tar -xzf "paperclipai-server-$VER.tgz" package/dist/vendor/paperclip-runner && rm -f ./*.tgz)
fi
rm -rf packages/paperclip-runner/dist
cp -R "$CACHE/package/dist/vendor/paperclip-runner" packages/paperclip-runner/dist
# Our runner TypeScript changes (shared skill files) live in these bundles; the npm copies are upstream's.
node packages/paperclip-runner/scripts/build-verified-provider-entrypoints.mjs
(cd packages/paperclip-runner && sh -c "node scripts/record-build-inputs.mjs --begin && node scripts/record-build-inputs.mjs --finish")
pnpm run preflight:workspace-links
# tailscale-https-broker needs a C compiler and is not used here.
PAPERCLIP_RUNNER_VENDOR_REQUIRE_CURRENT=1 pnpm -r \
  --filter "!@paperclipai/tailscale-https-broker" --filter "!@paperclipai/paperclip-runner" build
