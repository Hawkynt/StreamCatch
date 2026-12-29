#!/usr/bin/env bash
# Regenerates screenshots/*.png from the UI's demo mode with headless Firefox.
# Usage: tools/screenshots.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmpbase="${TMPDIR:-/tmp}"
if ! mkdir -p "$tmpbase" 2>/dev/null || [ ! -w "$tmpbase" ]; then
  tmpbase="$root/.test-tmp"
  mkdir -p "$tmpbase"
fi
work="$(mktemp -d "$tmpbase/streamcatch-shots.XXXXXX")"
trap 'kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT
(cd "$root/extension" && exec python3 -m http.server 8798 --bind 127.0.0.1 >/dev/null 2>&1) & server=$!
sleep 1
shoot() { # out_name width height url_path
  local name="$1" w="$2" h="$3" path="${4:-$1.html}"
  rm -rf "$work/profile" "$work/home"; mkdir -p "$work/profile" "$work/home/.cache" "$work/home/.config" "$work/home/run"
  [ -d "$HOME/.wryayer" ] && ln -s "$HOME/.wryayer" "$work/home/.wryayer"
  HOME="$work/home" XDG_CACHE_HOME="$work/home/.cache" XDG_CONFIG_HOME="$work/home/.config" XDG_RUNTIME_DIR="$work/home/run" \
    firefox --headless -no-remote -profile "$work/profile" --window-size="$w,$h" \
    --screenshot "$work/$name.png" "http://127.0.0.1:8798/src/ui/$path"
  cp "$work/$name.png" "$root/screenshots/$name.png"
}
mkdir -p "$root/screenshots"
shoot popup 380 545
shoot manager 960 780
shoot filters 960 880
shoot template-builder 960 1120 "filters.html?tab=prefs"
