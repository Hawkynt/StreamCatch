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
shoot() { # out_name width height url_path
  local name="$1" w="$2" h="$3" path="${4:-$1.html}"
  rm -rf "$work/profile" "$work/home"; mkdir -p "$work/profile" "$work/home/.cache" "$work/home/.config" "$work/home/run"
  HOME="$work/home" XDG_CACHE_HOME="$work/home/.cache" XDG_CONFIG_HOME="$work/home/.config" XDG_RUNTIME_DIR="$work/home/run" \
    firefox --headless -no-remote -profile "$work/profile" --window-size="$w,$h" \
    --screenshot "$root/screenshots/$name.png" "http://127.0.0.1:8798/src/ui/$path"
}
mkdir -p "$root/screenshots"
shoot popup 380 860
shoot manager 980 1050
shoot catalog 980 1040 "manager.html?view=catalog"
shoot downloads-dashboard 980 940 "manager.html?view=downloads"
shoot all-tabs 980 460 "manager.html?view=tabs"
shoot filters 980 1060
shoot template-builder 980 1120 "filters.html?tab=prefs"
shoot plugins 980 1020 "filters.html?tab=plugins"
shoot backup 980 640 "filters.html?tab=backup"
