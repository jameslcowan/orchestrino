#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export OPENCODE_CONFIG_DIR="$tmp/test config"
cfg=$OPENCODE_CONFIG_DIR

bash install.sh
[[ ! -e "$cfg/opencode.jsonc" ]]
for f in agents/*.md commands/*.md; do cmp "$f" "$cfg/$f"; done
bash install.sh --claude-search
bash install.sh --claude-search
cmp opencode.jsonc "$cfg/opencode.jsonc"
printf 'local changes\n' >> "$cfg/commands/arena.md"
bash install.sh --remove
[[ -f "$cfg/commands/arena.md" && ! -e "$cfg/agents/neon-build.md" && ! -e "$cfg/opencode.jsonc" ]]
if bash install.sh 2>/dev/null; then exit 1; fi
[[ ! -e "$cfg/agents/neon-build.md" ]]
rm "$cfg/commands/arena.md"
echo '{}' > "$cfg/opencode.json"
if bash install.sh --claude-search 2>/dev/null; then exit 1; fi
[[ ! -e "$cfg/opencode.jsonc" ]]
ln -s "$tmp/nonexistent" "$cfg/agents/panel-gpt.md"
if bash install.sh 2>/dev/null; then exit 1; fi
[[ ! -e "$tmp/nonexistent" ]]
echo 'Installer checks passed.'
