#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "$0")" && pwd)
dest=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode}
case "$dest" in /*) ;; *) echo 'Use an absolute config directory.' >&2; exit 1 ;; esac
cd "$root"
files=(agents/*.md commands/*.md)
receipt="$dest/.opencode-neon-files"

digest() {
  if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1
}
for path in "$receipt" "$dest/agents" "$dest/commands"; do
  [[ ! -L "$path" ]] || { echo "Refusing symlink at $path" >&2; exit 1; }
done
case "${1:-}" in
  --remove)
    [[ -f "$receipt" && ! -L "$receipt" ]] || { echo 'No install receipt.'; exit 0; }
    while read -r expected file; do
      [[ "$file" =~ ^(commands|agents)/[a-z0-9-]+\.md$ || "$file" == opencode.jsonc ]] || continue
      if [[ -f "$dest/$file" && ! -L "$dest/$file" && "$(digest < "$dest/$file")" == "$expected" ]]; then
        rm -- "$dest/$file"
      elif [[ -e "$dest/$file" ]]; then
        echo "Kept modified $dest/$file"
      fi
    done < "$receipt"
    rm -- "$receipt"
    exit 0 ;;
  --claude-search)
    if [[ -e "$dest/opencode.json" ]] || { [[ -e "$dest/opencode.jsonc" ]] && ! cmp -s opencode.jsonc "$dest/opencode.jsonc"; }; then
      echo 'Existing config found. Merge the websearch setting from opencode.jsonc manually.' >&2
      exit 1
    fi
    files+=(opencode.jsonc) ;;
  '') ;;
  *) echo 'Usage: bash install.sh [--claude-search | --remove]' >&2; exit 2 ;;
esac

for file in "${files[@]}"; do
  if [[ -L "$dest/$file" ]] || { [[ -e "$dest/$file" ]] && ! cmp -s "$file" "$dest/$file"; }; then
    echo "Conflict at $dest/$file. No files installed." >&2
    exit 1
  fi
done
mkdir -p "$dest/commands" "$dest/agents"
touch "$receipt"
for file in "${files[@]}"; do
  [[ ! -e "$dest/$file" ]] || continue
  (set -C; cat "$file" > "$dest/$file")
  printf '%s %s\n' "$(digest < "$file")" "$file" >> "$receipt"
done
echo "Ready in $dest. Run opencode reload."
