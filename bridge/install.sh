#!/usr/bin/env bash
# Install a user-owned snapshot. Editing a checkout never changes a registered tool.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
die() { echo "$*" >&2; exit 1; }
[[ $# == 0 || ( $# == 1 && $1 == --remove ) ]] || die 'Usage: bash bridge/install.sh [--remove]'
for bin in node sha256sum; do command -v "$bin" >/dev/null || die "Missing $bin"; done
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || die 'Use Node 22+'
app="$HOME/.local/share/orchestrino/app"
oc="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
entry="$app/bridge/index.mjs"
receipt="$app/.files"
src=() dst=() hosts=()
add() { src+=("$1"); dst+=("$2"); }
for f in bridge/{index,team,guard,login,mcp,opencode,native,claude,native-opencode,extra,peers,harnesses,results}.mjs core/{intent,routing,team,preferences}.mjs; do add "$f" "$app/$f"; done
if command -v opencode >/dev/null || { [[ -f $receipt ]] && grep -Fq "$oc/plugins/orchestrino/" "$receipt"; }; then
  for f in quota-{google,grok,copilot,rpc}.mjs; do add "core/$f" "$oc/plugins/core/$f"; done
  for f in guard.mjs login.mjs server.js; do add "bridge/$f" "$oc/plugins/orchestrino/$f"; done
  add bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
  add bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
fi
add bridge/SKILL.md "$HOME/.agents/skills/orchestrino/SKILL.md"
add bridge/SKILL.md "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/orchestrino/SKILL.md"
for host in codex claude; do
  command -v "$host" >/dev/null || continue
  hosts+=("$host")
  if config=$("$host" mcp get orchestrino 2>/dev/null); then
    [[ $config == *"$entry"* && -f $receipt ]] || die "Existing $host registration. Resolve it first."
  fi
done
for f in "$receipt" "${dst[@]}"; do
  [[ $f == /* ]] || die 'Use absolute configuration directories.'
  while [[ -n $f && $f != "$HOME" ]]; do
    [[ ! -L $f ]] || die "Unexpected link at $f"
    f=${f%/*}
  done
done
for i in "${!dst[@]}"; do
  f=${dst[i]}
  [[ -e $f ]] || continue
  [[ -f $f ]] || die "Expected a regular file at $f"
  if [[ -f $receipt ]]; then
    grep -Fxq -- "$(sha256sum "$f")" "$receipt" || die "Modified file. Inspect $f"
  else
    die "Refusing to take ownership of $f"
  fi
done
if [[ ${1:-} == --remove ]]; then
  [[ -f $receipt ]] || die 'No bridge installation found.'
  for host in "${hosts[@]}"; do
    "$host" mcp get orchestrino &>/dev/null || continue
    if [[ $host == codex ]]; then codex mcp remove orchestrino
    else claude mcp remove --scope user orchestrino; fi
  done
  rm -f -- "${dst[@]}" "$receipt"
  if command -v opencode >/dev/null; then opencode reload; fi
  exit 0
fi
for i in "${!dst[@]}"; do
  install -D -m 600 "${src[i]}" "${dst[i]}"
done
sha256sum "${dst[@]}" > "$receipt"
if command -v opencode >/dev/null; then opencode reload; fi
for host in "${hosts[@]}"; do
  "$host" mcp get orchestrino &>/dev/null && continue
  scope=()
  if [[ $host == claude ]]; then scope=(--scope user); fi
  "$host" mcp add "${scope[@]}" orchestrino -- "$(command -v node)" "$entry" mcp
done
if command -v opencode >/dev/null; then node "$entry" status; fi
echo "Restart registered clients. For other stdio MCP hosts, use node \"$entry\" mcp"
