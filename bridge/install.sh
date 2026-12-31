#!/usr/bin/env bash
# Install a user-owned snapshot. Editing a checkout never changes a registered tool.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
die() { echo "$*" >&2; exit 1; }
export PATH="$HOME/.local/bin:$PATH:$HOME/.grok/bin"
[[ $# == 0 || ( $# == 1 && ( $1 == --remove || $1 == --dry-run || $1 == --opencode ) ) ]] || die 'Usage: bash bridge/install.sh [--dry-run | --remove | --opencode]'
for bin in node sha256sum; do command -v "$bin" >/dev/null || die "Missing $bin"; done
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || die 'Use Node 22+'
app="$HOME/.local/share/orchestrino/app"
oc=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode}
entry="$app/bridge/index.mjs"
receipt="$app/.files"
checkout="$app/.checkout"
launcher="$HOME/.local/bin/orchestrino"
src=() dst=() hosts=() missing=()
add() { src+=("$1"); dst+=("$2"); }
for f in bridge/{index,team,guard,login,mcp,opencode,native,claude,native-opencode,extra,peers,harnesses,results,onboarding}.mjs core/{intent,routing,team,preferences}.mjs; do add "$f" "$app/$f"; done
add bridge/orchestrino "$launcher"
native=false
if [[ ${ORCHESTRINO_NATIVE:-} == 1 || -e $app/orchestrino ]] ||
  { [[ -f $receipt ]] && grep -Fq "  $app/orchestrino" "$receipt"; }; then
  native=true
  for f in native/{adapter,request,board-adapter}.mjs plugins/neon-requests/{usage,quota-claude}.mjs \
    board/{notifications,reports,runner,server,store}.mjs board/{board,lanes,notify,sw,theme}.js \
    board/{index.html,board.css,apple-touch-icon.png,icon-192.png,icon-512.png,manifest.webmanifest,package.json,package-lock.json} \
    docs/assets/{mark,claude,gemini,githubcopilot,grok,openai}.svg docs/assets/{type.css,source-serif-4.woff2,inter.woff2,Inter-LICENSE.txt,Source-Serif-4-LICENSE.txt,Lobe-Icons-LICENSE.txt}; do
    add "$f" "$app/$f"
  done
  add native/target/release/orchestrino "$app/orchestrino"
fi
if command -v opencode >/dev/null || { [[ -f $receipt ]] && grep -Fq "$oc/plugins/orchestrino/" "$receipt"; }; then
  for f in quota-{google,grok,copilot,rpc}.mjs; do add "core/$f" "$oc/plugins/core/$f"; done
  for f in guard.mjs login.mjs server.js; do add "bridge/$f" "$oc/plugins/orchestrino/$f"; done
  add bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
  add bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
fi
add bridge/SKILL.md "$HOME/.agents/skills/orchestrino/SKILL.md"
add bridge/SKILL.md "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/orchestrino/SKILL.md"
for f in "$receipt" "$checkout" "${dst[@]}"; do
  [[ $f == /* ]] || die 'Use absolute configuration directories.'
  [[ ! -e $f || -f $f ]] || die "Expected a regular file at $f"
  while [[ -n $f && $f != "$HOME" ]]; do
    [[ ! -L $f ]] || die "Unexpected link at $f"
    f=${f%/*}
    [[ ! -e $f || -d $f ]] || die "Expected a directory at $f"
  done
done
[[ ! -f $checkout || -f $receipt ]] || die "Refusing to overwrite $checkout"
for i in "${!dst[@]}"; do
  [[ ${1:-} == --remove || ${dst[i]} == "$app/orchestrino" || -f ${src[i]} ]] || die "Missing ${src[i]}. Use a complete checkout."
  f=${dst[i]}
  [[ -e $f ]] || continue
  if [[ -f $receipt ]]; then
    grep -Fxq -- "$(sha256sum "$f")" "$receipt" || die "Modified file. Inspect $f"
  else
    die "Refusing to take ownership of $f"
  fi
done
for host in codex claude; do
  command -v "$host" >/dev/null || continue
  hosts+=("$host")
  [[ ${1:-} != --dry-run ]] || continue
  if config=$("$host" mcp get orchestrino 2>/dev/null); then
    [[ $config == *"$entry"* && -f $receipt ]] || die "Existing $host registration. Resolve it first."
  else
    missing+=("$host")
  fi
done
if [[ ${1:-} == --dry-run ]]; then
  if "$native"; then echo 'Would build and install the Rust runtime with Cargo.'; fi
  echo "Would install ${#dst[@]} files including $app and $launcher."
  echo "Would check and register missing hosts: ${hosts[*]:-none}."
  if command -v opencode >/dev/null; then echo "Would install the guard in $oc and reload OpenCode."; fi
  exit 0
fi
if [[ ${1:-} == --remove ]]; then
  [[ -f $receipt ]] || die 'No bridge installation found.'
  for host in "${hosts[@]}"; do
    "$host" mcp get orchestrino &>/dev/null || continue
    if [[ $host == codex ]]; then codex mcp remove orchestrino
    else claude mcp remove --scope user orchestrino; fi
  done
  rm -f -- "${dst[@]}" "$receipt" "$checkout"
  if command -v opencode >/dev/null; then opencode reload; fi
  exit 0
fi
if "$native"; then
  command -v cargo >/dev/null || die 'Install Rust and Cargo for the native build.'
  cargo build --manifest-path native/Cargo.toml --target-dir native/target --locked --release
fi
if [[ ${1:-} == --opencode ]]; then
  command -v opencode >/dev/null || die 'Install OpenCode first.'
  bash install.sh --lead
fi
mkdir -p "$app"
stage=$(mktemp -d "$app/.install.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
pwd -P > "$stage/checkout"
for i in "${!dst[@]}"; do
  install -m 600 "${src[i]}" "$stage/$i"
  if [[ ${dst[i]} == "$launcher" || ${dst[i]} == "$app/orchestrino" ]]; then chmod 700 "$stage/$i"; fi
  hash=$(sha256sum < "$stage/$i")
  printf '%s  %s\n' "${hash%% *}" "${dst[i]}" >> "$stage/new"
done
# Accept the old and new hashes during replacement so interrupted updates resume.
if [[ -f $receipt ]]; then cat "$receipt" > "$stage/pending"; fi
cat "$stage/new" >> "$stage/pending"
mv -fT "$stage/pending" "$receipt"
for i in "${!dst[@]}"; do
  f=${dst[i]}
  mkdir -p "${f%/*}"
  mv -fT "$stage/$i" "$f"
done
mv -fT "$stage/new" "$receipt"
mv -fT "$stage/checkout" "$checkout"
if command -v opencode >/dev/null; then
  opencode reload || echo 'OpenCode reload failed. Restart OpenCode before using its workers.' >&2
fi
for host in "${missing[@]}"; do
  scope=()
  if [[ $host == claude ]]; then scope=(--scope user); fi
  "$host" mcp add "${scope[@]}" orchestrino -- "$(command -v node)" "$entry" mcp
done
echo "Registered clients: ${hosts[*]:-none}."
if (( ${#hosts[@]} )); then echo 'Restart registered clients. Say “Walk me through Orchestrino setup.”'; fi
echo "For other stdio MCP hosts, use node \"$entry\" mcp"
