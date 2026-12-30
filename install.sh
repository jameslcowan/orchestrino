#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "$0")" && pwd)
dest=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode}
case "$dest" in /*) ;; *) echo 'Use an absolute config directory.' >&2; exit 1 ;; esac
cd "$root"
receipt="$dest/.opencode-neon-files"

digest() {
  if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1
}
for path in "$receipt" "$dest/agents" "$dest/commands"; do
  [[ ! -L "$path" ]] || { echo "Refusing symlink at $path" >&2; exit 1; }
done

if [[ $# == 1 && $1 == --remove ]]; then
  [[ -f "$receipt" ]] || { echo 'No install receipt.'; exit 0; }
  while read -r expected file; do
    [[ "$file" =~ ^(commands|agents)/[a-z0-9-]+\.md$ || "$file" == opencode.jsonc || "$file" == plugins/lead.js ]] || continue
    if [[ ! -L "$dest/${file%/*}" && ! -L "$dest/$file" && -f "$dest/$file" && "$(digest < "$dest/$file")" == "$expected" ]]; then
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
  [[ ! -L "$dest/plugins" ]] || { echo "Refusing symlink at $dest/plugins" >&2; exit 1; }
  files+=(plugins/lead.js)
fi

# Stage the exact contents before checking for conflicts. Workers always keep their models.
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/agents" "$stage/commands" "$stage/plugins"
for file in "${files[@]}"; do
  if "$lead" && [[ "$file" == commands/* || "$file" == agents/neon-* ]]; then
    sed '/^model: /d' "$file" > "$stage/$file"
  else
    cp "$file" "$stage/$file"
  fi
  if [[ -L "$dest/$file" ]] || { [[ -e "$dest/$file" ]] && ! cmp -s "$stage/$file" "$dest/$file"; }; then
    echo "Conflict at $dest/$file. Remove the previous install before changing modes." >&2
    exit 1
  fi
done
mkdir -p "$dest/commands" "$dest/agents"
if "$lead"; then mkdir -p "$dest/plugins"; fi
touch "$receipt"
for file in "${files[@]}"; do
  [[ ! -e "$dest/$file" ]] || continue
  (set -C; cat "$stage/$file" > "$dest/$file")
  printf '%s %s\n' "$(digest < "$stage/$file")" "$file" >> "$receipt"
done
echo "Ready in $dest. Run opencode reload."
