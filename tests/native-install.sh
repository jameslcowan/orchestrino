#!/usr/bin/env bash
# Use the real release binary. The host/client PATH has no package manager,
# Node, JavaScript runtime, real providers or credentials.
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
home="$tmp/new home"
bin="$tmp/bin"
app="$home/.local/share/orchestrino/app"
cli="$home/.local/bin/orchestrino"
oc="$home/.config/opencode"
mkdir -p "$home" "$bin"
for tool in bash dirname sha256sum grep cmp install rm cat mkdir mktemp chmod mv awk cut sed cp; do
  ln -s "$(type -P "$tool")" "$bin/$tool"
done
cat > "$bin/cargo" <<'BUILD'
#!/bin/bash
set -eu
[[ $* == 'build --manifest-path native/Cargo.toml --target-dir native/target --locked --release' ]]
export PATH=$BUILD_PATH
exec cargo "$@"
BUILD
chmod 700 "$bin/cargo"
fixture() {
  env -i HOME="$home" PATH="$bin" BUILD_PATH="$PATH" \
    CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" \
    "$@" </dev/null
}
fixture bash setup.sh --dry-run | grep 'Rust runtime'
[[ -z $(find "$home" -mindepth 1 -print -quit) ]]
fixture bash setup.sh > "$tmp/first"
grep -q 'Registered clients: none' "$tmp/first"
grep -q 'No verified worker' "$tmp/first"
[[ -x $cli && -x $app/orchestrino && ! -e $app/bridge && ! -e $app/board ]]
version=$(fixture "$cli" --version)
[[ $version == "$(fixture native/target/release/orchestrino --version)" ]]
fixture "$cli" team list | grep 'Default lead'
for host in claude codex opencode; do
  cat > "$bin/$host" <<'CLIENT'
#!/bin/bash
set -eu
case "$1" in
  reload) exit 0 ;;
  api|app-server|login) exit 1 ;;
  --safe-mode)
    [[ $* == *"auth status --json" ]] || { echo unexpected > "$HOME/dispatch"; exit 1; }
    echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'
    exit ;;
  mcp) ;;
  *) echo "unexpected" > "$HOME/dispatch"; exit 1 ;;
esac
registration="$HOME/${0##*/}.registration"
case "$2" in
  get) cat "$registration" ;;
  add)
    [[ ! -e $registration && $* == *"orchestrino -- $HOME/.local/share/orchestrino/app/orchestrino mcp" ]]
    printf '  command: %s\n  args: mcp\n' "$HOME/.local/share/orchestrino/app/orchestrino" > "$registration" ;;
  remove) rm "$registration" ;;
  *) exit 1 ;;
esac
CLIENT
  chmod 700 "$bin/$host"
done
fixture bash setup.sh --native --opencode > "$tmp/second"
grep -q 'Ready · Claude Code' "$tmp/second"
cmp plugins/neon-requests/menu.js "$oc/plugins/neon-requests/menu.js"
grep -Fq '/app/orchestrino' "$oc/plugins/neon-requests/menu.js"
for host in codex claude; do grep -Fxq "  command: $app/orchestrino" "$home/$host.registration"; done
fixture "$cli" setup --json | grep -Fq '"worker":"Claude Code"'
fixture "$cli" doctor | grep 'Installed files verified'
fixture "$cli" repair --dry-run | grep 'Preview only'
rm "$app/orchestrino"
fixture "$cli" repair | grep 'Ready · Claude Code'
[[ ! -e $home/dispatch ]]
sha256sum --check --status "$app/.files"

# An MCP host may have no PATH at all. Exchange complete requests so server
# shutdown on stdin EOF cannot race the asynchronous tool call.
coproc SERVER { exec env -i HOME="$home" PATH=/absent "$app/orchestrino" mcp; }
pid=$SERVER_PID
input=${SERVER[1]}
output=${SERVER[0]}
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}' >&"$input"
IFS= read -r -t 10 init <&"$output"
[[ $init == *"\"version\":\"$version\""* ]]
printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"orchestrino_team","arguments":{"request":"Show my teams"}}}' >&"$input"
IFS= read -r -t 10 result <&"$output"
[[ $result == *'Default lead'* && $result != *'"isError":true'* ]]
exec {input}>&-
wait "$pid"
fixture bash bridge/install.sh --remove
fixture bash install.sh --remove
[[ ! -e $app/orchestrino && ! -e $cli && ! -e $home/claude.registration && ! -e $home/codex.registration ]]
echo 'Native install, repair, MCP and removal passed.'
