#!/usr/bin/env bash
# Exercise a clean home and an existing MCP registration without real clients.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}"
export HOME="$tmp/new home" ORCHESTRINO_NATIVE=1
unset CLAUDE_CONFIG_DIR XDG_CONFIG_HOME OPENCODE_CONFIG_DIR XDG_DATA_HOME XDG_CACHE_HOME
mkdir -p "$HOME" "$tmp/bin"
export PATH="$tmp/bin:$PATH"
app="$HOME/.local/share/orchestrino/app"
for bin in claude codex opencode; do
  cat > "$tmp/bin/$bin" <<'CLIENT'
#!/usr/bin/env bash
set -eu
[[ $1 == reload ]] && exit 0
[[ $1 == mcp ]]
registration="$HOME/${0##*/}.registration"
case $2 in
  get) cat "$registration" ;;
  add) echo "$*" > "$registration" ;;
  remove) : > "$registration" ;;
  *) exit 1 ;;
esac
CLIENT
  chmod 700 "$tmp/bin/$bin"
done
bash bridge/install.sh
unset ORCHESTRINO_NATIVE
"$HOME/.local/bin/orchestrino" --version
bash bridge/install.sh --dry-run | grep 'Rust runtime'
bash bridge/install.sh
# Desktop clients can start the MCP registration by its absolute node path
# while supplying a PATH that contains neither node nor the project.
node --input-type=module - "$app" <<'JS'
import {spawn} from "node:child_process"
import {createInterface} from "node:readline"
import assert from "node:assert/strict"
const entry = process.argv[2]+"/bridge/index.mjs"
const child=spawn(process.execPath,[entry,"mcp"],{env:{HOME:process.env.HOME,PATH:"/absent"},timeout:12000})
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
async function call(id,method,params) {
  child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n")
  return JSON.parse((await lines.next()).value).result
}
try {
  const init=await call(1,"initialize",{protocolVersion:"2025-11-25"})
  assert.equal(init.serverInfo.version,"0.6.0")
  const reply=await call(2,"tools/call",{name:"orchestrino_team",arguments:{request:"Show my teams"}})
  assert.ok(!reply.isError,reply.content[0].text)
} finally { child.stdin.end() }
JS
bash bridge/install.sh --remove
[[ ! -e $app/orchestrino && ! -e $HOME/.local/bin/orchestrino ]]
echo "Native install, repair, MCP and removal passed."
