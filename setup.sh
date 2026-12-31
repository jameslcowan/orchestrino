#!/usr/bin/env bash
# One entry point. The two existing installers own their files and validation.
set -euo pipefail
cd "$(dirname -- "$0")"
original_path=$PATH
export PATH="$HOME/.local/bin:$PATH:$HOME/.grok/bin"
dry=false plugin=auto
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=true ;;
    --native) : ;; # Compatibility with the former opt-in build.
    --opencode) plugin=true ;;
    --bridge) plugin=false ;;
    *) echo 'Usage: bash setup.sh [--opencode | --bridge] [--dry-run]' >&2; exit 2 ;;
  esac
done
if [[ $plugin == auto ]]; then
  plugin=false
  if command -v opencode >/dev/null && ! command -v codex >/dev/null && ! command -v claude >/dev/null; then plugin=true; fi
fi
if "$plugin" && ! command -v opencode >/dev/null; then
  echo 'OpenCode is missing. Install it first or run bash setup.sh --bridge.' >&2; exit 1
fi
echo 'Orchestrino · checking this computer'
check_setup() {
  bash bridge/install.sh --dry-run
  if "$plugin"; then bash install.sh --lead --dry-run; fi
}
if "$dry"; then check_setup; else check_setup >/dev/null; fi
if "$dry"; then echo 'Preview only. No changes or model calls.'; exit; fi
if "$plugin"; then bash bridge/install.sh --opencode; else bash bridge/install.sh; fi
if [[ $(PATH=$original_path command -v orchestrino || true) != "$HOME/.local/bin/orchestrino" ]]; then
  echo 'Use ~/.local/bin/orchestrino or add ~/.local/bin to your PATH.'
fi
if "$plugin"; then echo 'OpenCode · use /connect for model teams, then /leads.'; fi
exec "$HOME/.local/bin/orchestrino" setup
