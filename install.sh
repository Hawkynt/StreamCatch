#!/usr/bin/env bash
# StreamCatch interactive local installer for Linux and macOS.
# Detects installed browsers, lets you choose which to wire, builds the extension,
# registers Native Messaging autostart hosts, and starts/restarts the companion.
# Usage: ./install.sh [--browsers vivaldi,firefox] [--port 8770] [--yes]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PORT="${STREAMCATCH_PORT:-8770}"
CLI_BROWSERS=""
AUTO_YES=0

while [ $# -gt 0 ]; do
  case "$1" in
    --browsers) CLI_BROWSERS="${2:-}"; shift 2 ;;
    --port) PORT="${2:-8770}"; shift 2 ;;
    -y|--yes) AUTO_YES=1; shift ;;
    -h|--help)
      echo "Usage: ./install.sh [--browsers vivaldi,chrome,firefox] [--port 8770] [--yes]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

echo "=== StreamCatch Local Setup ==="

# 1. Prerequisites check
if ! command -v python3 >/dev/null 2>&1; then
  echo "[!] Python 3.9+ is required. Install python3 first." >&2
  exit 1
fi
echo "[✓] Python: $(python3 --version)"

if command -v ffmpeg >/dev/null 2>&1; then
  echo "[✓] FFmpeg: $(ffmpeg -version | head -n 1)"
else
  echo "[!] FFmpeg not found on PATH (required for MKV/MP4/AVI muxing & thumbnails)."
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "    Install: brew install ffmpeg"
  else
    echo "    Install: sudo apt install ffmpeg   (or dnf/pacman install ffmpeg)"
  fi
fi

if command -v yt-dlp >/dev/null 2>&1; then
  echo "[✓] yt-dlp: $(yt-dlp --version)"
else
  echo "[i] yt-dlp not found (optional — enables YouTube & custom adaptive extractors)."
  echo "    Install: python3 -m pip install --user -U yt-dlp"
fi

# 2. Build unpacked Chromium & Firefox extension bundles if Node is available
if command -v node >/dev/null 2>&1; then
  echo "[*] Building extension bundles (dist/chromium & dist/firefox)..."
  (cd "$ROOT" && node tools/build.mjs)
else
  echo "[i] Node.js not found — skipping extension build (install Node 22+ or use a release archive)."
fi

# 3. Auto-detect installed browsers and ask which ones to wire
BROWSER_LIST="$(python3 "$ROOT/companion/streamcatch.py" detect-browsers)"

if [ -n "$CLI_BROWSERS" ]; then
  SELECTED="$CLI_BROWSERS"
else
  echo ""
  echo "Detected browsers on this system:"
  mapfile -t LINES < <(python3 -c '
import json, sys
items = json.loads(sys.argv[1])
for i, b in enumerate(items, 1):
    mark = "*" if b["detected"] else " "
    print(f"{i}|{b[\"id\"]}|{b[\"name\"]}|{b[\"family\"]}|{mark}")
' "$BROWSER_LIST")

  DEFAULT_IDS=()
  for line in "${LINES[@]}"; do
    IFS='|' read -r idx bid bname bfam bmark <<< "$line"
    if [ "$bmark" = "*" ]; then
      printf "  [%s] %-18s (%s)  [detected]\n" "$idx" "$bname" "$bfam"
      DEFAULT_IDS+=("$bid")
    else
      printf "  [%s] %-18s (%s)\n" "$idx" "$bname" "$bfam"
    fi
  done

  if [ "${#DEFAULT_IDS[@]}" -eq 0 ]; then
    DEFAULT_CSV="vivaldi,chrome,firefox"
  else
    DEFAULT_CSV="$(IFS=,; echo "${DEFAULT_IDS[*]}")"
  fi

  if [ "$AUTO_YES" -eq 1 ]; then
    SELECTED="$DEFAULT_CSV"
  else
    echo ""
    printf "Which browsers to support? [Enter = detected (%s), 'all', or comma numbers e.g. 1,7]: " "$DEFAULT_CSV"
    read -r CHOICE || CHOICE=""
    CHOICE="$(echo "$CHOICE" | tr -d ' ')"
    if [ -z "$CHOICE" ]; then
      SELECTED="$DEFAULT_CSV"
    elif [ "$CHOICE" = "all" ]; then
      SELECTED="$(python3 -c 'import json,sys; print(",".join(b["id"] for b in json.loads(sys.argv[1])))' "$BROWSER_LIST")"
    else
      SELECTED="$(python3 -c '
import json, sys
items = json.loads(sys.argv[1])
picks = [p.strip().lower() for p in sys.argv[2].split(",") if p.strip()]
out = []
for p in picks:
    if p.isdigit() and 1 <= int(p) <= len(items):
        out.append(items[int(p)-1]["id"])
    elif any(b["id"] == p for b in items):
        out.append(p)
print(",".join(dict.fromkeys(out)))
' "$BROWSER_LIST" "$CHOICE")"
    fi
  fi
fi

if [ -z "$SELECTED" ]; then
  echo "[!] No browsers selected. Aborting." >&2
  exit 1
fi

echo ""
echo "[*] Registering Native Messaging autostart host for: $SELECTED"
python3 "$ROOT/companion/streamcatch.py" install-host --browsers "$SELECTED"

# 4. Restart companion server so the latest version is live immediately
echo "[*] Starting/restarting StreamCatch companion on 127.0.0.1:$PORT..."
pkill -f 'streamcatch\.py serve' 2>/dev/null || true
sleep 0.3
python3 -c "import subprocess, sys; subprocess.Popen([sys.executable, sys.argv[1], 'serve', '--port', sys.argv[2]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)" "$ROOT/companion/streamcatch.py" "$PORT"
sleep 0.6

if python3 "$ROOT/companion/streamcatch.py" status --port "$PORT" >/dev/null 2>&1; then
  echo "[✓] Companion is running:"
  python3 "$ROOT/companion/streamcatch.py" status --port "$PORT"
else
  echo "[!] Companion did not respond on port $PORT — start manually with:"
  echo "    python3 \"$ROOT/companion/streamcatch.py\" serve --port $PORT"
fi

echo ""
echo "=== Next step: Load the extension in your browser(s) ==="
echo "  Chromium / Vivaldi / Edge / Brave:"
echo "    1. Open chrome://extensions (or vivaldi://extensions)"
echo "    2. Enable Developer mode -> click 'Load unpacked'"
echo "    3. Select: $ROOT/dist/chromium"
echo "  Firefox:"
echo "    1. Open about:debugging#/runtime/this-firefox"
echo "    2. Click 'Load Temporary Add-on...' -> select: $ROOT/dist/firefox/manifest.json"
echo ""
echo "Tip: If you load the extension from a different path later, re-run ./install.sh to refresh its extension ID."
