#!/usr/bin/env bash
# Opt-in Linux/systemd smoke test with no provider access.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=$PWD/native/target/release/orchestrino
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
umask 077
export HOME=$tmp ORCHESTRINO_MAX_TASKS=96 ORCHESTRINO_RAM_PERCENT=20
dir=$HOME/.config/orchestrino/harnesses
mkdir -p "$dir"
cat > "$dir/scope-test" <<'SH'
#!/bin/sh
set -eu
case "$1" in
  check) echo '{"readOnly":true,"subscription":true,"apiFallback":false}' ;;
  run)
    cat >/dev/null
    root=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup)
    test "$(cat "$root/pids.max")" = 96
    test "$(cat "$root/memory.swap.max")" = 268435456
    test "$(cat "$root/memory.high")" -lt "$(cat "$root/memory.max")"
    echo scoped ;;
  *) exit 1 ;;
esac
SH
chmod 700 "$dir/scope-test"
"$bin" guard run 'Run a native swarm with scope-test to confirm limits' | grep -Fx scoped
"$bin" guard mcp <<< '{"jsonrpc":"2.0","method":"initialize","id":1,"params":{}}' | grep -q '"name":"orchestrino"'
echo 'Guarded CLI and MCP passed.'
