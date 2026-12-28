#!/usr/bin/env bash
# Regenerates screenshots/*.png from the UI's demo mode with headless Firefox.
# Usage: tools/screenshots.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmpbase="${TMPDIR:-$HOME/tmp}"
if ! mkdir -p "$tmpbase" 2>/dev/null || [ ! -w "$tmpbase" ]; then
  tmpbase="$root/.test-tmp"
  mkdir -p "$tmpbase"
fi
work="$(mktemp -d "$tmpbase/streamcatch-shots.XXXXXX")"
trap 'kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT
(cd "$root/extension" && exec python3 -m http.server 8798 --bind 127.0.0.1 >/dev/null 2>&1) & server=$!
sleep 1
shoot() { # name width height
  rm -rf "$work/profile" "$work/home"; mkdir -p "$work/profile" "$work/home/.cache" "$work/home/.config" "$work/home/run"
  HOME="$work/home" XDG_CACHE_HOME="$work/home/.cache" XDG_CONFIG_HOME="$work/home/.config" XDG_RUNTIME_DIR="$work/home/run" \
    firefox --headless -no-remote -profile "$work/profile" --window-size="$2,$3" \
    --screenshot "$root/screenshots/$1.png" "http://127.0.0.1:8798/src/ui/$1.html"
}
mkdir -p "$root/screenshots"
shoot popup 380 430
shoot manager 960 520
shoot filters 960 800
