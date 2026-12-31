#!/usr/bin/env bash
# Receipt, registration and recovery checks in a sandbox. The real locked Cargo
# build is exercised in native-install.sh.
set -euo pipefail
cd "$(dirname -- "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
home="$tmp/test home"
bin="$tmp/bin"
mkdir -p "$bin" "$home" "$tmp/checkout/bridge" "$tmp/checkout/core" "$tmp/checkout/native/target/release"
cp bridge/{install.sh,orchestrino,SKILL.md,guard.mjs,login.mjs,server.js,orchestrino-*.md} "$tmp/checkout/bridge"
cp core/quota-{google,grok,copilot,rpc}.mjs "$tmp/checkout/core"
cp setup.sh "$tmp/checkout"
cd "$tmp/checkout"
for tool in bash dirname sha256sum grep cmp install rm cat mkdir mktemp chmod; do
  ln -s "$(type -P "$tool")" "$bin/$tool"
done
cat > "$bin/stub" <<'STUB'
#!/bin/bash
set -euo pipefail
host=${0##*/}
entry="$HOME/.local/share/orchestrino/app/orchestrino"
case "$host" in
  mv)
    [[ ! -e "$HOME/block-move" || ${!#} != "$HOME/.local/bin/orchestrino" ]] || exit 1
    exec /bin/mv "$@" ;;
  cargo)
    [[ $* == 'build --manifest-path native/Cargo.toml --target-dir native/target --locked --release' ]]
    printf '#!/bin/bash\necho "installed $*"\n' > native/target/release/orchestrino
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
  [[ ! -e $file && $# == 4 && $2 == -- && $3 == "$entry" && $4 == mcp ]]
  [[ ! -f "$HOME/block-$host" ]] || exit 1
  printf '  Command: %s\n  Args: mcp\n' "$entry" > "$file"
else
  [[ $# == 1 && -f $file ]]
  rm "$file"
fi
STUB
chmod +x "$bin/stub"
for host in cargo opencode codex claude mv; do ln -s stub "$bin/$host"; done
bridge_install() { env -i HOME="$home" PATH="$bin" bash bridge/install.sh "$@"; }
launcher() { env -i HOME="$home" PATH="$bin" "$home/.local/bin/orchestrino" "$@"; }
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
[[ -x "$home/.local/bin/orchestrino" && -x "$app/orchestrino" ]]
[[ $(<"$app/.checkout") == "$(pwd -P)" && $(stat -c %a "$app/.checkout") == 600 ]]
for host in codex claude; do grep -Fxq "  Command: $app/orchestrino" "$home/$host.registration"; done
for dir in .agents .claude; do cmp bridge/SKILL.md "$home/$dir/skills/orchestrino/SKILL.md"; done
cmp bridge/server.js "$oc/plugins/orchestrino/server.js"
cmp bridge/orchestrino-worker.md "$oc/agents/orchestrino-worker.md"
cmp bridge/orchestrino-reader.md "$oc/agents/orchestrino-reader.md"
[[ $(launcher --version) == 'installed --version' && ! -e $app/bridge ]]
launcher repair --dry-run | grep 'Preview only'
launcher update --dry-run | grep 'Preview only'

# A similar-looking foreign registration must survive update and removal.
cp "$home/codex.registration" "$tmp/owned"
printf '  command: %s.old\n  args: mcp\n' "$app/orchestrino" > "$home/codex.registration"
for op in '' --remove; do
  if bridge_install $op 2>"$tmp/error"; then exit 1; fi
  grep -Fq 'Existing codex registration' "$tmp/error"
done
mv "$tmp/owned" "$home/codex.registration"
echo '  Scope: Project config' >> "$home/claude.registration"
if bridge_install --remove 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Existing claude registration' "$tmp/error"
[[ -e $home/codex.registration && -e $home/claude.registration ]]

# Simulate an older managed installation, including an interrupted replacement.
mkdir -p "$app/bridge" "$app/board"
legacy="$app/bridge/index.mjs"
rm "$app/orchestrino"
echo old > "$legacy"
echo old > "$app/board/board.js"
for host in codex claude; do printf '  command: /usr/bin/node\n  args: %s mcp\n' "$legacy" > "$home/$host.registration"; done
if bridge_install 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Existing codex registration' "$tmp/error"
echo old > "$home/.local/bin/orchestrino"
find "$home" -type f ! -name .files ! -name .checkout ! -name events ! -name '*.registration' -exec sha256sum {} + > "$app/.files"
bridge_install --dry-run >/dev/null
[[ $(<"$legacy") == old ]]
echo 'local edit' >> "$legacy"
if bridge_install 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Modified file' "$tmp/error"
echo old > "$legacy"
touch "$home/block-move"
if bridge_install; then exit 1; fi
[[ -x $app/orchestrino && $(<"$legacy") == old && $(<"$home/.local/bin/orchestrino") == old ]]
rm "$home/block-move"
touch "$home/block-claude"
if bridge_install; then exit 1; fi
[[ -x $app/orchestrino && -e $legacy && -e $home/codex.registration && ! -e $home/claude.registration ]]
rm "$home/block-claude"
launcher repair > "$tmp/repaired"
grep -Fq 'installed setup' "$tmp/repaired"
cmp bridge/orchestrino "$home/.local/bin/orchestrino"
sha256sum --check --status "$app/.files"
[[ ! -e $legacy && ! -e $app/board/board.js ]]
for host in codex claude; do grep -Fxq "  Command: $app/orchestrino" "$home/$host.registration"; done
echo 'local edit' >> "$app/orchestrino"
if bridge_install 2>"$tmp/error"; then exit 1; fi
grep -Fq 'Modified file' "$tmp/error"
grep -Fxq 'local edit' "$app/orchestrino"
cp native/target/release/orchestrino "$app/orchestrino"
bridge_install --remove
[[ $(<"$home/events") == $'reload\nreload\nreload\nreload\nreload' ]]
[[ -z $(find "$home" -type f ! -name events -print -quit) ]]
custom_install() { env -i HOME="$home" PATH="$bin" OPENCODE_CONFIG_DIR="$tmp/custom config" bash bridge/install.sh "$@"; }
custom_install
cmp bridge/server.js "$tmp/custom config/plugins/orchestrino/server.js"
[[ ! -e $oc/plugins/orchestrino/server.js ]]
custom_install --remove
for path in "$app/.checkout" "$app/orchestrino" "$home/.local/bin/orchestrino"; do
  ln -s "$tmp/elsewhere" "$path"
  if bridge_install 2>/dev/null; then exit 1; fi
  [[ ! -e "$tmp/elsewhere" ]]
  rm "$path"
done
echo 'belongs to user' > "$home/.local/bin/orchestrino"
if bridge_install 2>/dev/null; then exit 1; fi
grep -q 'belongs to user' "$home/.local/bin/orchestrino"
rm "$home/.local/bin/orchestrino"
rm "$bin/opencode" "$bin/claude" "$bin/codex"
bridge_install > "$tmp/report"
grep -q 'none' "$tmp/report"
[[ -f $app/orchestrino && ! -e $oc/agents/orchestrino-reader.md ]]
bridge_install --remove
[[ ! -f $app/orchestrino ]]
echo 'Bridge installer checks passed.'
