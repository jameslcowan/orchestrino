#!/usr/bin/env bash
# Opt-in Linux/systemd smoke test with no provider access.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=$PWD/native/target/release/orchestrino
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
umask 077
unset ORCHESTRINO_MAX_PROCESSES ORCHESTRINO_RESERVE_MIB ORCHESTRINO_ENTERING_SCOPE
export HOME=$tmp XDG_CONFIG_HOME=$tmp/.config ORCHESTRINO_MAX_TASKS=96 ORCHESTRINO_RAM_PERCENT=20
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
# The same policy applies when a GUI client starts MCP without shell exports.
cfg="$XDG_CONFIG_HOME/orchestrino/resources.json"
echo '{"guard":true,"maxProcesses":3,"reserveMiB":32,"maxTasks":96,"ramPercent":20}' > "$cfg"
unset ORCHESTRINO_MAX_TASKS ORCHESTRINO_RAM_PERCENT
view=$("$bin" resources)
grep -q '0/3 slots' <<< "$view"
grep -q '32 MiB reserved' <<< "$view"
"$bin" run 'Run a native swarm with scope-test to check policy' | grep -Fx scoped
"$bin" mcp <<< '{"jsonrpc":"2.0","method":"initialize","id":1,"params":{}}' | grep -q '"name":"orchestrino"'
ORCHESTRINO_MAX_PROCESSES=2 "$bin" resources | grep -q '0/2 slots'
echo '{"guard":true,"maxProcesses":0}' > "$cfg"
if "$bin" resources >/dev/null 2>&1; then echo 'Invalid profile accepted' >&2; exit 1; fi
echo 'Guarded CLI, MCP and persistent limits passed.'
