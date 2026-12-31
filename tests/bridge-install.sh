#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
home="$tmp/test home"
bin="$tmp/bin"
mkdir "$bin" "$home"
for tool in bash dirname sha256sum grep cmp install rm cat; do
  ln -s "$(type -P "$tool")" "$bin/$tool"
done
cat > "$bin/stub" <<'STUB'
#!/bin/bash
set -euo pipefail
host=${0##*/}
entry="$HOME/.local/share/orchestrino/app/bridge/index.mjs"
case "$host" in
  node)
    if [[ $1 == -e ]]; then exit 0; fi
    [[ $# == 2 && $1 == "$entry" && $2 == status && -f $entry ]]
    echo status >> "$HOME/events"
    exit ;;
  opencode) [[ $* == reload ]]; echo reload >> "$HOME/events"; exit ;;
esac
[[ $1 == mcp ]]
file="$HOME/$host.registration"
case "$2" in
  get) [[ $3 == orchestrino && -f $file ]]; cat "$file"; exit ;;
  add|remove) action=$2; shift 2 ;;
  *) exit 1 ;;
esac
if [[ $host == claude ]]; then [[ $1 == --scope && $2 == user ]]; shift 2; fi
[[ $1 == orchestrino ]]
if [[ $action == add ]]; then
  [[ ! -e $file && $# == 5 && $2 == -- && $3 == "$PATH/node" && $4 == "$entry" && $5 == mcp ]]
  echo "$entry" > "$file"
else
  [[ $# == 1 && -f $file ]]
  rm "$file"
fi
STUB
chmod +x "$bin/stub"
for host in node opencode codex claude; do ln -s stub "$bin/$host"; done
bridge_install() { env -i HOME="$home" PATH="$bin" bash bridge/install.sh "$@"; }

app="$home/.local/share/orchestrino/app"
oc="$home/.config/opencode"
bridge_install
for host in codex claude; do [[ $(<"$home/$host.registration") == "$app/bridge/index.mjs" ]]; done
for dir in .agents .claude; do cmp bridge/SKILL.md "$home/$dir/skills/orchestrino/SKILL.md"; done
cmp bridge/server.js "$oc/plugins/orchestrino/server.js"
cmp bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
cmp bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
for f in native claude native-opencode extra peers harnesses results; do cmp "bridge/$f.mjs" "$app/bridge/$f.mjs"; done
bridge_install
sha256sum --check --status "$app/.files"

echo 'local edit' >> "$app/core/intent.mjs"
if bridge_install 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Modified file' "$tmp/error"
grep -Fxq 'local edit' "$app/core/intent.mjs"
cp core/intent.mjs "$app/core/intent.mjs"
bridge_install --remove
[[ $(<"$home/events") == $'reload\nstatus\nreload\nstatus\nreload' ]]
[[ -z $(find "$home" -type f ! -name events -print -quit) ]]
rm "$bin/opencode" "$bin/claude" "$bin/codex"
bridge_install
[[ -f $app/bridge/index.mjs && ! -e $oc/agents/orchestrino-reader.md ]]
bridge_install --remove
[[ ! -f $app/bridge/index.mjs ]]
echo 'Bridge installer checks passed.'
