#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "$0")" && pwd)
dest=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode}
case "$dest" in /*) ;; *) echo 'Use an absolute config directory.' >&2; exit 1 ;; esac
cd "$root"
receipt="$dest/.opencode-neon-files"
# Install the shared parser before either watched entry point imports it.
plugins=(core/{routing,intent,team,preferences}.mjs core/quota-{google,grok,copilot,rpc}.mjs plugins/neon-requests/{quota-claude,usage}.mjs plugins/neon-requests/{roster,intent,menu,tui}.js plugins/lead.js)

digest() {
  if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1
}
managed_file() {
  local plugin
  [[ "$1" =~ ^(commands|agents)/[a-z0-9-]+\.md$ || "$1" == opencode.jsonc ]] && return 0
  for plugin in "${plugins[@]}"; do
    [[ "$1" == "$plugin" ]] && return 0
  done
  return 1
}
# Check each component from the config directory down, even during removal.
safe_path() {
  local path="$dest" rest="$1"
  while [[ "$rest" == */* ]]; do
    path="$path/${rest%%/*}"
    [[ ! -L "$path" && ( ! -e "$path" || -d "$path" ) ]] || return 1
    rest=${rest#*/}
  done
  [[ ! -L "$path/$rest" && ( ! -e "$path/$rest" || -f "$path/$rest" ) ]]
}
for path in "$dest" "$receipt" "$dest/agents" "$dest/commands"; do
  [[ ! -L "$path" ]] || { echo "Refusing symlink at $path" >&2; exit 1; }
done
if [[ -e $receipt && ! -f $receipt ]]; then echo "Expected a receipt file at $receipt" >&2; exit 1; fi

if [[ $# == 1 && $1 == --remove ]]; then
  [[ -f "$receipt" ]] || { echo 'No install receipt.'; exit 0; }
  while read -r expected file; do
    managed_file "$file" || continue
    if ! safe_path "$file"; then
      echo "Kept unsafe path $dest/$file"
    elif [[ -f "$dest/$file" && "$(digest < "$dest/$file")" == "$expected" ]]; then
      rm -- "$dest/$file"
    elif [[ -e "$dest/$file" ]]; then
      echo "Kept modified $dest/$file"
    fi
  done < "$receipt"
  rm -- "$receipt"
  exit 0
fi

lead=false
search=false
preview=false
for option in "$@"; do
  case "$option" in
    --lead) lead=true ;;
    --claude-search) search=true ;;
    --dry-run) preview=true ;;
    *) echo 'Usage: bash install.sh [--lead] [--claude-search] [--dry-run] | --remove' >&2; exit 2 ;;
  esac
done

files=(agents/*.md commands/*.md)
if "$search"; then
  [[ ! -e "$dest/opencode.json" ]] || { echo 'Existing opencode.json. Merge websearch manually.' >&2; exit 1; }
  files+=(opencode.jsonc)
fi
if "$lead"; then
  files+=("${plugins[@]}")
elif [[ -f $receipt ]] && grep -Fq ' plugins/lead.js' "$receipt"; then
  echo 'Use --lead to update switchable leads, or --remove before switching to fixed models.' >&2
  exit 1
fi

# Stage the exact contents before checking for conflicts. Workers always keep their models.
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/core" "$stage/agents" "$stage/commands" "$stage/plugins/neon-requests"
updates=()
for file in "${files[@]}"; do
  if "$lead" && [[ "$file" == commands/* || "$file" == agents/neon-* ]]; then
    sed '/^model: /d' "$file" > "$stage/$file"
  else
    cp "$file" "$stage/$file"
  fi
  safe_path "$file" || { echo "Unsafe path at $dest/$file" >&2; exit 1; }
  if [[ -f "$dest/$file" ]]; then
    cmp -s "$stage/$file" "$dest/$file" && continue
    if [[ ! -f $receipt ]] || ! grep -Fxq "$(digest < "$dest/$file") $file" "$receipt"; then
      echo "Conflict at $dest/$file. Review local edits before updating." >&2
      exit 1
    fi
  fi
  updates+=("$file")
done
if "$preview"; then
  echo "Would install or update ${#updates[@]} files in $dest."
  exit 0
fi
if (( ! ${#updates[@]} )); then echo "Already up to date in $dest."; exit 0; fi
mkdir -p "$dest/commands" "$dest/agents"
if "$lead"; then mkdir -p "$dest/core" "$dest/plugins/neon-requests"; fi
# Keep both old and new hashes until all file replacements succeed.
txn=$(mktemp -d "$dest/.install.XXXXXXXX")
trap 'rm -rf -- "$stage" "$txn"' EXIT
if [[ -f $receipt ]]; then cat "$receipt" > "$txn/pending"; fi
for file in "${updates[@]}"; do
  printf '%s %s\n' "$(digest < "$stage/$file")" "$file" >> "$txn/pending"
done
awk '{entry[$2]=$0} END {for(f in entry) print entry[f]}' "$txn/pending" > "$txn/final"
mv -f "$txn/pending" "$receipt"
for file in "${updates[@]}"; do
  cat "$stage/$file" > "$txn/file"
  mv -f "$txn/file" "$dest/$file"
done
mv -f "$txn/final" "$receipt"
echo "Ready in $dest. Run opencode reload."
