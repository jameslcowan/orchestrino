#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export OPENCODE_CONFIG_DIR="$tmp/test config"
cfg=$OPENCODE_CONFIG_DIR
bash install.sh --lead --dry-run > "$tmp/plan"
grep -Fq "$cfg" "$tmp/plan"
[[ ! -e "$cfg" ]]
bash install.sh
[[ ! -e "$cfg/opencode.jsonc" && ! -e "$cfg/plugins" ]]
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
if bash install.sh 2>/dev/null; then exit 1; fi
for f in commands/*.md agents/neon-*.md; do
  if grep -q '^model:' "$cfg/$f"; then exit 1; fi
done
plugins=(core/{routing,intent,team,preferences}.mjs core/quota-{google,grok,copilot,rpc}.mjs plugins/neon-requests/{quota-claude,usage}.mjs plugins/lead.js plugins/neon-requests/{roster,intent,menu,tui}.js)
grep -q '^model: google-ai-plan/gemini-4-neon$' "$cfg/agents/panel-neon.md"
for lead in neon-panel neon-build; do
  grep -q 'resource: "panel-neon", effect: allow' "$cfg/agents/$lead.md"
  grep -q 'resource: "panel-copilot", effect: ask' "$cfg/agents/$lead.md"
done
for f in agents/panel-*.md agents/source-*.md "${plugins[@]}"; do cmp "$f" "$cfg/$f"; done
expected=(agents/*.md commands/*.md opencode.jsonc "${plugins[@]}")
[[ $(wc -l < "$cfg/.opencode-neon-files") -eq ${#expected[@]} ]]
# Simulate the previous release's receipt. A dry run never applies the upgrade.
echo previous > "$cfg/plugins/lead.js"
hash=$(sha256sum < "$cfg/plugins/lead.js" | cut -d' ' -f1)
sed -i "s|^.* plugins/lead.js$|$hash plugins/lead.js|" "$cfg/.opencode-neon-files"
bash install.sh --lead --dry-run >/dev/null
[[ $(<"$cfg/plugins/lead.js") == previous ]]
bash install.sh --lead
cmp plugins/lead.js "$cfg/plugins/lead.js"
[[ $(wc -l < "$cfg/.opencode-neon-files") -eq ${#expected[@]} ]]
echo modified > "$cfg/plugins/lead.js"
if bash install.sh --lead 2>/dev/null; then exit 1; fi
grep -q 'modified' "$cfg/plugins/lead.js"
cp plugins/lead.js "$cfg/plugins/lead.js"
bash install.sh --remove
[[ -z $(find "$cfg" -type f -print -quit) ]]

# Keep identical preexisting files and local edits. Conflicts must stop the whole install.
cp plugins/neon-requests/intent.js "$cfg/plugins/neon-requests/"
echo 'custom TUI' > "$cfg/plugins/neon-requests/tui.js"
if bash install.sh --lead 2>/dev/null; then exit 1; fi
[[ ! -e "$cfg/plugins/lead.js" && ! -e "$cfg/agents/neon-build.md" ]]
rm "$cfg/plugins/neon-requests/tui.js"
bash install.sh --lead
echo 'custom TUI' > "$cfg/plugins/neon-requests/tui.js"
bash install.sh --remove
cmp plugins/neon-requests/intent.js "$cfg/plugins/neon-requests/intent.js"
[[ $(cat "$cfg/plugins/neon-requests/tui.js") == 'custom TUI' && ! -e "$cfg/plugins/lead.js" ]]

# A directory or file replaced by a symlink must never expose its target to removal.
for path in core plugins plugins/neon-requests plugins/neon-requests/tui.js; do
  export OPENCODE_CONFIG_DIR="$tmp/link-${path##*/}"
  cfg=$OPENCODE_CONFIG_DIR
  target="$tmp/outside-${path##*/}"
  bash install.sh --lead
  mv "$cfg/$path" "$target"
  ln -s "$target" "$cfg/$path"
  bash install.sh --remove
  [[ -L "$cfg/$path" ]]
  if [[ "$path" == core ]]; then cmp core/intent.mjs "$target/intent.mjs"; else cmp plugins/neon-requests/tui.js "$cfg/plugins/neon-requests/tui.js"; fi
  if bash install.sh --lead 2>/dev/null; then exit 1; fi
  [[ ! -e "$cfg/agents/neon-build.md" && ! -e "$cfg/.opencode-neon-files" ]]
done
echo 'Installer checks passed.'
