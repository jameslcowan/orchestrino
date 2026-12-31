#!/usr/bin/env bash
# Optional migration check. Requires Git history, cached Cargo dependencies,
# jq and Node for the archived host. Build the new release binary first.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
current="$PWD/native/target/release/orchestrino"
[[ -x "$current" ]] || { echo 'Run cargo build --release --manifest-path native/Cargo.toml' >&2; exit 1; }
node=$(type -P node)
tmp=$(mktemp -d)
tmp=$(cd "$tmp" && pwd -P)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/archive"
git archive 6cc66a0 | tar -xf - -C "$tmp/archive"
CARGO_TARGET_DIR="$tmp/archive/native/target" cargo build --locked --offline --quiet --manifest-path "$tmp/archive/native/Cargo.toml"

# Both clients see only a disposable home and this test's own executables.
# The new host has no node on PATH or JS adapters beside its binary.
cat >"$tmp/worker" <<'SH'
#!/bin/sh
set -eu
id=${0##*/}
if [ "$1" = check ]; then
  api=false
  if [ "$id" = paid ]; then api=true; fi
  echo '{"subscription":true,"readOnly":true,"apiFallback":'$api'}'
  exit
fi
[ "$1" = run ]
IFS= read -r phase
/bin/cat >/dev/null
echo "$id $phase" >> "$HOME/calls"
case "$phase" in
  "Phase: work") echo "review from $id";;
  "Phase: plan") echo '{"criteria":["correctness","coverage"]}';;
  "Phase: synthesize") echo "decision by $id";;
  *) exit 1;;
esac
SH
cat >"$tmp/claude" <<'SH'
#!/bin/sh
case "$*" in
  *'auth status --json') echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';;
  *'--setting-sources '*)
    read -r query
    case "$query" in *get_usage*) ;; *) exit 1;; esac
    echo '{"type":"control_response","response":{"request_id":"limits","subtype":"success","response":{"subscription_type":"max","rate_limits_available":true,"rate_limits":{"five_hour":{"utilization":28,"resets_at":"2100-01-01T00:00:00Z"}}}}}';;
  *'--tools Read,Grep,Glob')
    /bin/cat >/dev/null
    echo sample >> "$HOME/calls"
    echo '{"type":"result","subtype":"success","is_error":false,"result":"Booking reviewed"}';;
  *) exit 1;;
esac
SH

cli() { (cd "$home" && env -i HOME="$home" PATH="$home/bin" "$exe" "$@" </dev/null); }
preview() {
  local result
  result=$(cli preview "$1")
  # Compare the original line exactly. Verify only the added receipt separately.
  if [[ $version == new ]]; then
    grep -Fq "Planned Orchestrino calls · 4 · one read-only $2 per worker · $3 (also a worker)" <<<"$result"
    grep -Fxq "Brief · task included · context none · excerpts 0 (0 bytes)" <<<"$result"
    grep -Fxq "Client slots · 6 shared · workers queue when full" <<<"$result"
    grep -Fxq "No API-key fallback for built-ins. Provider request counts vary." <<<"$result"
    result=${result%%$'\n'*}
  fi
  printf '%s\n' "$result"
}
for version in old new; do
  home="$tmp/$version"
  adapters="$home/.config/orchestrino/harnesses"
  mkdir -p "$home/bin" "$adapters"
  if [[ $version = old ]]; then
    exe="$tmp/archive/native/target/debug/orchestrino"
    ln -s "$node" "$home/bin/node"
  else
    exe="$current"
  fi
  install -m 700 "$tmp/claude" "$home/bin/claude"
  for name in local-a local-b paid; do install -m 700 "$tmp/worker" "$adapters/$name"; done
  install -m 722 "$tmp/worker" "$adapters/untrusted"

  {
    cli team
    cli usage | awk '{$1=$1}1' >"$home/usage"
    grep -F 'Claude 5h 72% left · reset 2100-01-01 00:00 UTC' "$home/usage"
    cat "$home/usage"
    cli lead local-a
    preview 'Run a native swarm with local-a and local-b to review this' assignment 'local-a plans and synthesizes'
    arena='Have local-b lead a native arena with local-a and local-b to review this'
    preview "$arena" proposal 'local-b plans and judges'
    if cli run 'Run a native swarm with untrusted to review this' 2>"$home/error"; then exit 1; fi
    grep -F 'Unknown native harness "untrusted"' "$home/error"
    if cli run 'Run a native swarm with paid and local-a to review this' 2>"$home/error"; then exit 1; fi
    # Error wording changed, but the blocked client and no-call guarantee must agree.
    grep -Eo 'No calls made.*Unavailable · paid' "$home/error"
    cli setup --json >"$home/setup"
    jq -e '.worker=="Claude Code" and (.message | contains("No worker has run.") and contains("No API-key fallback."))' "$home/setup"
    sample=$(jq -er .request "$home/setup")
    echo "$sample"
    [[ ! -e $home/calls ]]
    # The saved lead must never turn the setup sample into a multi-call run.
    cli run "$sample"
    [[ $(cat "$home/calls") = sample ]]
    cli run "$arena"
    cli lead host
    cli run 'Run a native swarm with local-a and local-b to review this'
    [[ $(wc -l <"$home/calls") -eq 7 ]]
    sort "$home/calls"
  } > "$home/stdout"
  sed -E 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/RUN_ID/g' "$home/stdout" >"$home/result"
  jq -eSs 'if length != 3 or any(.status != "completed") then error("missing report")
    else map(del(.id,.createdAt,.updatedAt,.deadlineAt,.workers[].updatedAt)) | sort_by(.title) end' \
    "$home"/.local/share/orchestrino/runs/*.json >> "$home/result"
done
diff -u "$tmp/old/result" "$tmp/new/result"
echo "Host parity passed for limits, teams, leads, previews, blocked workers, setup sample, arena, swarm and journals."
