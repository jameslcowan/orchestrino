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
for option in "$@"; do
  case "$option" in
    --lead) lead=true ;;
    --claude-search) search=true ;;
    *) echo 'Usage: bash install.sh [--lead] [--claude-search] | --remove' >&2; exit 2 ;;
  esac
done

files=(agents/*.md commands/*.md)
if "$search"; then
  [[ ! -e "$dest/opencode.json" ]] || { echo 'Existing opencode.json. Merge websearch manually.' >&2; exit 1; }
  files+=(opencode.jsonc)
fi
if "$lead"; then
  files+=("${plugins[@]}")
fi

# Stage the exact contents before checking for conflicts. Workers always keep their models.
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/core" "$stage/agents" "$stage/commands" "$stage/plugins/neon-requests"
for file in "${files[@]}"; do
  if "$lead" && [[ "$file" == commands/* || "$file" == agents/neon-* ]]; then
    sed '/^model: /d' "$file" > "$stage/$file"
  else
    cp "$file" "$stage/$file"
  fi
  if ! safe_path "$file" || { [[ -e "$dest/$file" ]] && ! cmp -s "$stage/$file" "$dest/$file"; }; then
    echo "Conflict at $dest/$file. Remove the previous install before changing modes." >&2
    exit 1
  fi
done
mkdir -p "$dest/commands" "$dest/agents"
if "$lead"; then mkdir -p "$dest/core" "$dest/plugins/neon-requests"; fi
touch "$receipt"
for file in "${files[@]}"; do
  [[ ! -e "$dest/$file" ]] || continue
  (set -C; cat "$stage/$file" > "$dest/$file")
  printf '%s %s\n' "$(digest < "$stage/$file")" "$file" >> "$receipt"
done
echo "Ready in $dest. Run opencode reload."
