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

export OPENCODE_CONFIG_DIR="$tmp/switchable"
cfg=$OPENCODE_CONFIG_DIR
bash install.sh --lead --claude-search
bash install.sh --claude-search --lead
for f in commands/*.md agents/neon-*.md; do
  if grep -q '^model:' "$cfg/$f"; then exit 1; fi
done
for f in agents/panel-*.md agents/source-*.md plugins/lead.js; do cmp "$f" "$cfg/$f"; done
[[ $(wc -l < "$cfg/.opencode-neon-files") -eq 17 ]]
bash install.sh --remove
[[ -z $(find "$cfg" -type f -print -quit) ]]
echo 'Installer checks passed.'
