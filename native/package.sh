#!/usr/bin/env bash
# Archive the executable and required notices. The optional OpenCode plugin
# bundle runs inside that client and is never loaded by the standalone host.
set -euo pipefail
cd "$(dirname "$0")/.."
target=$(pwd)/native/target
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
bin=orchestrino
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) platform=windows; bin=orchestrino.exe ;;
  Linux) platform=linux ;;
  Darwin) platform=macos ;;
  *) exit 2 ;;
esac
name="orchestrino-$platform-$(uname -m)"
out="$tmp/$name"
mkdir -p "$out/plugins/core" "$out/plugins/orchestrino" "$out/agents"
cp "$target/release/$bin" "$out/"
chmod 755 "$out/$bin"
cp LICENSE native/README.md bridge/SKILL.md docs/assets/{Inter-LICENSE,Source-Serif-4-LICENSE,Lobe-Icons-LICENSE}.txt "$out/"
cp core/quota-{google,grok,copilot,rpc}.mjs "$out/plugins/core/"
cp bridge/{guard.mjs,login.mjs,server.js} "$out/plugins/orchestrino/"
cp bridge/orchestrino-{reader,worker}.md "$out/agents/"
archive="$target/$name.tar.gz"
(cd "$tmp" && tar -czf - "$name") > "$archive"
mkdir "$tmp/check" "$tmp/empty"
cd "$tmp/check"
tar -xzf - < "$archive"
test -x "$name/$bin"
# Use a deliberately empty search path and no client logins.
hello='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}'
isolated() { PATH="$tmp/empty" HOME="$tmp/empty" USERPROFILE="$tmp/empty" "./$name/$bin" "$@"; }
isolated --version
isolated --help | grep -q orchestrino
isolated mcp <<< "$hello" | grep -q '"name":"orchestrino"'
echo "$archive"
