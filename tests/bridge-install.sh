#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
home="$tmp/test home"
bin="$tmp/bin"
mkdir "$bin" "$home"
for tool in bash dirname sha256sum grep cmp install rm cat mkdir mktemp chmod; do
  ln -s "$(type -P "$tool")" "$bin/$tool"
done
cat > "$bin/stub" <<'STUB'
#!/bin/bash
set -euo pipefail
host=${0##*/}
entry="$HOME/.local/share/orchestrino/app/bridge/index.mjs"
case "$host" in
  mv)
    [[ ! -e "$HOME/block-move" || ${!#} != "$HOME/.local/bin/orchestrino" ]] || exit 1
    exec /bin/mv "$@" ;;
  node)
    if [[ $1 == -e ]]; then exit 0; fi
    exit 1 ;;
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
  [[ ! -e $file && $# == 5 && $2 == -- && $3 == "$(command -v node)" && $4 == "$entry" && $5 == mcp ]]
  [[ ! -f "$HOME/block-$host" ]] || exit 1
  echo "$entry" > "$file"
else
  [[ $# == 1 && -f $file ]]
  rm "$file"
fi
STUB
chmod +x "$bin/stub"
for host in node opencode codex claude mv; do ln -s stub "$bin/$host"; done
bridge_install() { env -i HOME="$home" PATH="$bin" bash bridge/install.sh "$@"; }

app="$home/.local/share/orchestrino/app"
oc="$home/.config/opencode"
bridge_install --dry-run > "$tmp/plan"
grep -Fq "$app" "$tmp/plan"
grep -Fq 'codex' "$tmp/plan"
[[ -z $(find "$home" -mindepth 1 -print -quit) ]]
touch "$home/block-claude"
if bridge_install; then exit 1; fi
[[ -f "$home/codex.registration" && ! -e "$home/claude.registration" ]]
rm "$home/block-claude"
bridge_install > "$tmp/report"
grep -Fq 'codex claude' "$tmp/report"
cmp bridge/orchestrino "$home/.local/bin/orchestrino"
[[ -x "$home/.local/bin/orchestrino" ]]
[[ $(<"$app/.checkout") == "$(pwd -P)" && $(stat -c %a "$app/.checkout") == 600 ]]
for host in codex claude; do [[ $(<"$home/$host.registration") == "$app/bridge/index.mjs" ]]; done
for dir in .agents .claude; do cmp bridge/SKILL.md "$home/$dir/skills/orchestrino/SKILL.md"; done
cmp bridge/server.js "$oc/plugins/orchestrino/server.js"
cmp bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
cmp bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
for f in native claude native-opencode extra peers harnesses results onboarding; do cmp "bridge/$f.mjs" "$app/bridge/$f.mjs"; done
echo old > "$app/bridge/onboarding.mjs"
echo old > "$home/.local/bin/orchestrino"
find "$home" -type f ! -name .files ! -name .checkout ! -name events ! -name '*.registration' -exec sha256sum {} + > "$app/.files"
bridge_install --dry-run >/dev/null
[[ $(<"$app/bridge/onboarding.mjs") == old ]]
touch "$home/block-move"
if bridge_install; then exit 1; fi
cmp bridge/onboarding.mjs "$app/bridge/onboarding.mjs"
[[ $(<"$home/.local/bin/orchestrino") == old ]]
rm "$home/block-move"
bridge_install
cmp bridge/orchestrino "$home/.local/bin/orchestrino"
sha256sum --check --status "$app/.files"

echo 'local edit' >> "$app/core/intent.mjs"
if bridge_install 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Modified file' "$tmp/error"
grep -Fxq 'local edit' "$app/core/intent.mjs"
cp core/intent.mjs "$app/core/intent.mjs"
bridge_install --remove
[[ $(<"$home/events") == $'reload\nreload\nreload\nreload' ]]
[[ -z $(find "$home" -type f ! -name events -print -quit) ]]
custom_install() { env -i HOME="$home" PATH="$bin" OPENCODE_CONFIG_DIR="$tmp/custom config" bash bridge/install.sh "$@"; }
custom_install
cmp bridge/server.js "$tmp/custom config/plugins/orchestrino/server.js"
[[ ! -e $oc/plugins/orchestrino/server.js ]]
custom_install --remove
ln -s "$tmp/elsewhere" "$app/.checkout"
if bridge_install 2>/dev/null; then exit 1; fi
[[ ! -e "$tmp/elsewhere" ]]
rm "$app/.checkout"
ln -s "$tmp/elsewhere" "$home/.local/bin/orchestrino"
if bridge_install 2>/dev/null; then exit 1; fi
[[ ! -e "$tmp/elsewhere" ]]
rm "$home/.local/bin/orchestrino"
echo 'belongs to user' > "$home/.local/bin/orchestrino"
if bridge_install 2>/dev/null; then exit 1; fi
grep -q 'belongs to user' "$home/.local/bin/orchestrino"
rm "$home/.local/bin/orchestrino"
rm "$bin/opencode" "$bin/claude" "$bin/codex"
bridge_install > "$tmp/report"
grep -q 'none' "$tmp/report"
[[ -f $app/bridge/index.mjs && ! -e $oc/agents/orchestrino-reader.md ]]
bridge_install --remove
[[ ! -f $app/bridge/index.mjs ]]

# Exercise the launcher without a real remote, installer or user configuration.
mkdir -p "$tmp/source" "$oc"
echo "$tmp/source" > "$app/.checkout"
echo 'echo "setup $*" >> "$HOME/actions"' > "$tmp/source/setup.sh"
cat > "$bin/git" <<'GIT'
#!/bin/bash
case "$*" in
  'remote get-url --all origin')
    if [[ $STATE == foreign ]]; then echo https://example.org/other; else echo https://github.com/jameslcowan/orchestrino.git; fi ;;
  'rev-parse --show-toplevel') echo "$PWD" ;;
  'branch --show-current')
    case $STATE in detached) exit 0 ;; other) echo feature/rust-host ;; *) echo main ;; esac ;;
  'status --porcelain --untracked-files=normal')
    case $STATE in dirty) echo '?? local' ;; error) exit 1 ;; esac ;;
  pull*) echo "$*" >> "$HOME/actions"; [[ $STATE != diverged ]] ;;
  *) exit 1 ;;
esac
GIT
chmod +x "$bin/git"
check() { env -i HOME="$home" PATH="$bin" STATE="$state" bash bridge/orchestrino "$@"; }
for state in foreign detached other dirty error; do
  if check update --dry-run 2>/dev/null || check update 2>/dev/null; then exit 1; fi
done
[[ ! -e $home/actions ]]
check repair --dry-run
state=clean
check update --dry-run
[[ $(<"$home/actions") == $'setup --bridge --dry-run\nsetup --bridge --dry-run' ]]
echo 'hash plugins/lead.js' > "$oc/.opencode-neon-files"
> "$home/actions"
check update
[[ $(<"$home/actions") == $'pull --ff-only origin main\nsetup --opencode' ]]
state=diverged
> "$home/actions"
if check update; then exit 1; fi
[[ $(<"$home/actions") == 'pull --ff-only origin main' ]]
echo 'Bridge installer checks passed.'
