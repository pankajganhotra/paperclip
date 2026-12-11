#!/usr/bin/env bash
# Installs the tvc CLI for the current user.
set -euo pipefail
install -D -m 0755 "$(dirname "$0")/tvc" "$HOME/.local/bin/tvc"
echo "installed $HOME/.local/bin/tvc"
