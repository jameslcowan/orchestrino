#!/usr/bin/env bash
# Register a private binary so editing a checkout cannot change a host's MCP server.
set -euo pipefail
umask 077
cd "$(dirname -- "$0")/.."
die() { echo "$*" >&2; exit 1; }
export PATH="$HOME/.local/bin:$PATH:$HOME/.grok/bin"
op=${1:-}
[[ $# == 0 || ( $# == 1 && ( $op == --remove || $op == --dry-run || $op == --opencode || $op == --native ) ) ]] ||
  die 'Usage: bash bridge/install.sh [--dry-run | --remove | --opencode]'
command -v sha256sum >/dev/null || die 'Missing sha256sum.'
app="$HOME/.local/share/orchestrino/app"
oc=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode}
entry="$app/orchestrino"
legacy="$app/bridge/index.mjs"
receipt="$app/.files"
checkout="$app/.checkout"
launcher="$HOME/.local/bin/orchestrino"
src=() dst=() hosts=() missing=() migrate=() retire=()
add() { src+=("$1"); dst+=("$2"); }
safe_path() {
  local f=$1
  [[ $f == /* && $f != *$'\n'* && $f != *\\* ]] || die 'Use absolute configuration directories without newlines or backslashes.'
  [[ ! -e $f || -f $f ]] || die "Expected a regular file at $f"
  while [[ -n $f && $f != "$HOME" ]]; do
    [[ ! -L $f ]] || die "Unexpected link at $f"
    f=${f%/*}
    [[ ! -e $f || -d $f ]] || die "Expected a directory at $f"
  done
}
safe_path "$receipt"
safe_path "$checkout"
[[ ! -f $checkout || -f $receipt ]] || die "Refusing to overwrite $checkout"
managed() {
  local hash path
  [[ -f $receipt ]] || return 1
  while read -r hash path; do
    [[ $hash =~ ^[0-9a-f]{64}$ && $path == "$1" ]] && return 0
  done < "$receipt"
  return 1
}
verify() {
  local f=$1
  safe_path "$f"
  [[ -e $f ]] || return 0
  [[ -f $receipt ]] || die "Refusing to take ownership of $f"
  grep -Fxq -- "$(sha256sum "$f")" "$receipt" || die "Modified file. Inspect $f"
}
add native/target/release/orchestrino "$entry"
add bridge/orchestrino "$launcher"
if command -v opencode >/dev/null || managed "$oc/plugins/orchestrino/server.js"; then
  for f in quota-{google,grok,copilot,rpc}.mjs; do add "core/$f" "$oc/plugins/core/$f"; done
  for f in guard.mjs login.mjs server.js; do add "bridge/$f" "$oc/plugins/orchestrino/$f"; done
  add bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
  add bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
fi
add bridge/SKILL.md "$HOME/.agents/skills/orchestrino/SKILL.md"
add bridge/SKILL.md "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/orchestrino/SKILL.md"
for i in "${!dst[@]}"; do
  [[ $op == --remove || ${dst[i]} == "$entry" || -f ${src[i]} ]] || die "Missing ${src[i]}. Use a complete checkout."
  verify "${dst[i]}"
done
# The prior host copied these fixed files. Never delete paths supplied by a receipt.
if [[ -f $receipt ]]; then
  for f in bridge/{index,team,guard,login,mcp,opencode,native,claude,native-opencode,extra,peers,harnesses,results,onboarding}.mjs \
    core/{intent,routing,team,preferences}.mjs native/{adapter,request,board-adapter}.mjs \
    plugins/neon-requests/{usage,quota-claude}.mjs board/{notifications,reports,runner,server,store}.mjs \
    board/{board,lanes,notify,sw,theme}.js board/{index.html,board.css,apple-touch-icon.png,icon-192.png,icon-512.png,manifest.webmanifest,package.json,package-lock.json} \
    docs/assets/{mark,claude,gemini,githubcopilot,grok,openai}.svg docs/assets/{dm-sans.woff2,DM-Sans-LICENSE.txt,type.css,newsreader.woff2,Newsreader-LICENSE.txt,source-serif-4.woff2,inter.woff2,Inter-LICENSE.txt,Source-Serif-4-LICENSE.txt,Lobe-Icons-LICENSE.txt}; do
    managed "$app/$f" || continue
    verify "$app/$f"
    retire+=("$app/$f")
  done
fi

# Both clients report Command and Args. Match the whole invocation and its
# original receipt before replacing or removing any existing registration.
registration() {
  local config=$1 line command= args= scope=
  while read -r line; do
    case "${line,,}" in
      command:*) command=${line#*: } ;;
      args:*) args=${line#*: } ;;
      scope:*) scope=${line#*: } ;;
    esac
  done <<< "$config"
  if [[ -n $scope && ${scope,,} != user && ${scope,,} != "user config"* ]]; then
    echo foreign
  elif managed "$entry" && { [[ $command == "$entry" && $args == mcp ]] ||
      [[ $config == "$entry" || $config == "$entry mcp" ]]; }; then
    echo native
  elif managed "$legacy" && { [[ ( $command == node || $command == /*/node ) &&
      ( $args == "$legacy mcp" || $args == "\"$legacy\" mcp" || $args == "'$legacy' mcp" ) ]] ||
      [[ $config == "$legacy" ]]; }; then
    echo legacy
  else
    echo foreign
  fi
}
unregister() {
  if [[ $1 == claude ]]; then claude mcp remove --scope user orchestrino
  else codex mcp remove orchestrino; fi
}
register() {
  if [[ $1 == claude ]]; then claude mcp add --scope user orchestrino -- "$entry" mcp
  else codex mcp add orchestrino -- "$entry" mcp; fi
}
for host in codex claude; do
  command -v "$host" >/dev/null || continue
  hosts+=("$host")
  [[ $op != --dry-run ]] || continue
  if config=$("$host" mcp get orchestrino 2>/dev/null); then
    case "$(registration "$config")" in
      native) ;;
      legacy) migrate+=("$host") ;;
      *) die "Existing $host registration. Resolve it first." ;;
    esac
  else
    missing+=("$host")
  fi
done
if [[ $op == --dry-run ]]; then
  echo 'Would build and install the Rust runtime with Cargo.'
  echo "Would install ${#dst[@]} files including $app and $launcher."
  echo "Would check and register hosts: ${hosts[*]:-none}."
  if command -v opencode >/dev/null; then echo "Would install the guard in $oc and reload OpenCode."; fi
  exit 0
fi
if [[ $op == --remove ]]; then
  [[ -f $receipt ]] || die 'No bridge installation found.'
  for host in "${hosts[@]}"; do
    config=$("$host" mcp get orchestrino 2>/dev/null) || continue
    [[ $(registration "$config") != foreign ]] || die "Refusing to remove unrelated $host registration."
    unregister "$host"
  done
  rm -f -- "${dst[@]}" "${retire[@]}" "$receipt" "$checkout"
  if command -v opencode >/dev/null; then opencode reload; fi
  exit 0
fi

command -v cargo >/dev/null || die 'Install Rust and Cargo to build Orchestrino.'
cargo build --manifest-path native/Cargo.toml --target-dir native/target --locked --release
if [[ $op == --opencode ]]; then
  command -v opencode >/dev/null || die 'Install OpenCode first.'
  bash install.sh --lead
fi
mkdir -p "$app"
stage=$(mktemp -d "$app/.install.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
pwd -P > "$stage/checkout"
for i in "${!dst[@]}"; do
  install -m 600 "${src[i]}" "$stage/$i"
  if [[ ${dst[i]} == "$launcher" || ${dst[i]} == "$entry" ]]; then chmod 700 "$stage/$i"; fi
  hash=$(sha256sum < "$stage/$i")
  printf '%s  %s\n' "${hash%% *}" "${dst[i]}" >> "$stage/new"
done
# Keep both hashes until every file and client has switched, so repair can resume.
if [[ -f $receipt ]]; then cat "$receipt" > "$stage/pending"; fi
cat "$stage/new" >> "$stage/pending"
mv -fT "$stage/pending" "$receipt"
for i in "${!dst[@]}"; do
  f=${dst[i]}
  mkdir -p "${f%/*}"
  mv -fT "$stage/$i" "$f"
done
mv -fT "$stage/checkout" "$checkout"
if command -v opencode >/dev/null; then
  opencode reload || echo 'OpenCode reload failed. Restart OpenCode before using its workers.' >&2
fi
for host in "${migrate[@]}"; do
  config=$("$host" mcp get orchestrino)
  [[ $(registration "$config") == legacy ]] || die "Registration changed for $host. Check and retry."
  unregister "$host"
  register "$host"
done
for host in "${missing[@]}"; do register "$host"; done
if managed "$app/native/adapter.mjs"; then
  echo 'Upgrading from the 0.6 adapter. Fully quit and reopen all MCP clients, including Codex and Claude Code.'
  echo 'If you see “Keep the executable beside the native, bridge and board directories”, an old MCP server is still running.'
fi
for f in "${retire[@]}"; do verify "$f"; rm -f -- "$f"; done
mv -fT "$stage/new" "$receipt"
echo "Registered clients: ${hosts[*]:-none}."
if (( ${#hosts[@]} )); then echo 'Restart registered clients. Say “Walk me through Orchestrino setup.”'; fi
echo "For other stdio MCP hosts, use \"$entry\" mcp"
