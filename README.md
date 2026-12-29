# StreamCatch

[![License](https://img.shields.io/github/license/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/blob/main/LICENSE)
[![Language](https://img.shields.io/github/languages/top/Hawkynt/StreamCatch?color=8957D5)](https://github.com/Hawkynt/StreamCatch)

[![CI](https://img.shields.io/github/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hawkynt/StreamCatch/actions/workflows/ci.yml)
![Last Commit](https://img.shields.io/github/last-commit/Hawkynt/StreamCatch?branch=main)
![Activity](https://img.shields.io/github/commit-activity/m/Hawkynt/StreamCatch)

[![Stars](https://img.shields.io/github/stars/Hawkynt/StreamCatch?color=FFD700)](https://github.com/Hawkynt/StreamCatch/stargazers)
[![Forks](https://img.shields.io/github/forks/Hawkynt/StreamCatch?color=008080)](https://github.com/Hawkynt/StreamCatch/network/members)
[![Issues](https://img.shields.io/github/issues/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/issues)
![Code Size](https://img.shields.io/github/languages/code-size/Hawkynt/StreamCatch?color=4CAF50)
![Repo Size](https://img.shields.io/github/repo-size/Hawkynt/StreamCatch?color=FF9800)

[![Release](https://img.shields.io/github/v/release/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/releases/latest)
[![Nightly](https://img.shields.io/github/v/release/Hawkynt/StreamCatch?include_prereleases&sort=date&filter=nightly-*&label=nightly&color=FF9800)](https://github.com/Hawkynt/StreamCatch/releases)
[![Downloads](https://img.shields.io/github/downloads/Hawkynt/StreamCatch/total)](https://github.com/Hawkynt/StreamCatch/releases)

> A cross-browser media stream detector and adaptive multi-segment downloader for Chrome, Vivaldi,
> Edge, Brave and Firefox on Linux, Windows and macOS — pick exact video, audio and subtitle tracks,
> monitor live throughput on the Downloads Dashboard, auto-detect Movie/Show metadata with localized
> stream naming, filter noise per domain, and mux straight into MKV, MP4, WebM, MOV, AVI, TS or FLV.

![The StreamCatch toolbar popup](screenshots/popup.png)

## 🧭 Vision

Saving a video stream from a webpage should not mean juggling raw `.ts` chunks, mystery `index.m3u8`
filenames, single-threaded transfers, dirty release tags or manual FFmpeg commands. StreamCatch
pairs passive Manifest V3 stream detection with a zero-dependency local Python companion so you get
clean, properly tagged, multi-track media files on disk — without DRM circumvention, telemetry or
third-party cloud relays.

## ✨ Features

- **Universal non-DRM stream detection (VOD & live)** — passively observes all frames (including
  nested `<iframe>` players) via `webRequest`, read-only `fetch`/`XHR` manifest signature sniffing
  (`#EXTM3U` / `<MPD` even on extensionless or disguised-extension CDN URLs), and DOM `<video>` /
  `<audio>` / `<track>` probing. Supports progressive HTTP(S), VOD and live sliding-window HLS
  (including RFC 8216 `AES-128` clear-key transport encryption), static and dynamic MPEG-DASH, and
  optional `yt-dlp` extraction for adaptive non-DRM sites such as YouTube. Live recordings stream
  continuously until **Stop & Save** (or stream end) and mux directly to disk.
- **First-block `ffprobe` telemetry & internal-stream filtering** — probes the first segment or a
  bounded byte range (`Range: bytes=0-524287`) with `ffprobe` both automatically when domain/global
  filters depend on internal stream properties (codecs, bitrate, audio channels, duration, track
  counts) and as soon as the first block of any download arrives, surfacing `HEVC`, `AV1`, `H264`,
  `EAC3`, `AAC`, `OPUS`, bitrate, channels (`5.1`, `2.0`), resolution and framerate live.
- **User Site Plugin System & Batch Catalog Selection** — author or import site-specific JavaScript
  provider plugins (`.js`) that return shows, movies, seasons, episodes, hosters, resolutions, and
  languages. User plugins run inside an isolated null-origin sandbox (MV3 `"sandbox"` page on
  Chromium) with zero access to extension storage or APIs; a built-in pure-JS Schema.org JSON-LD
  provider works out of the box in all browsers. Pick seasons and tick multiple episodes in the
  inline popup selector or full **Catalog** tab — complete with hoster favicons, country-flag
  language badges, per-service ordered preference rules (re-orderable `Language / Quality / Hoster`
  priority + explicit ordered `#1 → #N` fallback rules), one-click preselection (with automatic
  fallback badges), and direct queueing through StreamCatch's normal stream, metadata, and download
  pipeline. User plugins and per-service catalog preferences are included automatically in portable
  Settings Backup & Import.
- **Downloads Dashboard, hoster favicons & per-entry speed sparklines** — live KPI cards (Live
  Speed, Total Downloaded, Active / Paused, Completed / Failed), an aggregate throughput area chart,
  queue status bar, top-hoster volume/speed breakdown with hoster favicons, and an inline
  speed-history sparkline beside every download's segmented progress bar.
- **Pause & Resume, temp-first staging & live metadata editing** — pause active HLS, DASH or ranged
  downloads without losing completed chunks and resume cleanly later. Transfers write to a
  `.streamcatch-tmp/` staging directory while online metadata lookup and first-block `ffprobe`
  resolve in parallel; retrieved metadata stays live-editable until muxing starts and the final
  output renames atomically once complete.
- **Multi-container muxing & exact track picking** — remux selected video, multiple audio tracks and
  multiple subtitle tracks directly into **MKV**, **MP4**, **WebM**, **MOV**, **AVI**, **TS** or
  **FLV** (with automatic transcode fallback when stream copy is incompatible). Every video, audio
  and subtitle track includes a flag + 3-letter ISO 639-2 language picker and editable MKV/MP4
  stream name.
- **Metadata cleaning, source URL embedding & cover art thumbnails** — strips dirty container/stream
  tags (`-map_metadata -1`), sets clean container & stream titles, embeds the originating page URL
  (`purl` + `comment`), and attaches thumbnails fetched from the website (`<video poster>`,
  `og:image`, JSON-LD) or generated via FFmpeg frame capture (embedded cover art in MKV/MP4/MOV plus
  optional `.jpg` sidecar).
- **Movie / Show metadata lookup & Interactive Template Builder** — queries open public metadata APIs
  (TVmaze, IMDb suggest, Wikidata) to classify Movies vs. TV Episodes and pull localized titles
  (defaulting resolved episodes to `{show} - S{season:00}E{episode:00}.{ext}` and movies to
  `{name} ({year:0000}).{ext}`). Supports numeric zero-padding (`{year:0000}`, `{episode:00}`),
  language/region aliases (`{name:ger}`, `{episodename:us}`), and ellipsis truncation (`{name:15}`,
  `{name:us,15}`). Includes a syntax-colored **Template Builder** with context-aware `{` and `:`
  autocomplete, live samples, built-in and custom user presets (global or multi-domain bound), and
  live preview.
- **Shared multi-domain filters, visual chip pickers & opt-in auto-download** — apply one rule or
  template preset across multiple domains/wildcards via visual chip pickers (domains, codecs,
  resolutions, languages). Selectable rule grid with search, one-click **Clone to domain…**,
  right-click *"Filter domain to similar items only"*, audio track count rules (`none (0)`,
  `exact N`, `at least N`, `at most N`, `range`), resolution/codec/bitrate/channel/size/duration
  thresholds, and opt-in auto-download with green badge flash, Shadow-DOM page toast, atomic
  deduplication, and originating-page filename snapshotting.
- **Adaptive 3-level live concurrency & segmented progress** — adjust concurrent segments **live**
  globally, per hoster, or per running file (`auto` or `1–128`). Automatically scales back on hoster
  rate limits (`HTTP 429`/`503`/`509`, connection resets, non-ranged hosts) or bandwidth saturation
  plateaus, highlighting auto-derived limits (`⚡`) with tooltips explaining why. Visualizes
  partitioned multi-segment progress (start + middle + end) and supports immediate socket-abort
  cancellation, restoring cancelled streams back to the detected list.
- **Configurable User-Agent spoofing, Settings Backup/Import & Native Messaging autostart** — clone
  the active browser's `User-Agent`, pass through captured request headers, use the companion
  default, or set a custom UA. Export and import all per-domain rules, global defaults, custom
  template presets, and hoster concurrency limits as portable JSON (**Merge** or **Replace** mode).
  Native Messaging autostarts the companion automatically, detects outdated companion versions, and
  provides copyable `sh` / `pwsh` / `cmd` start, restart, and missing-component (`ffmpeg` /
  `yt-dlp`) install commands with clipboard feedback.

## ⚡ One-Step Local Install

Clone the repository and run the interactive installer — it checks prerequisites, builds
`dist/chromium` and `dist/firefox`, auto-detects installed browsers, asks which ones you want to
support, registers Native Messaging autostart hosts, and starts the companion:

**Linux / macOS:**

```bash
./install.sh
```

(Non-interactive example: `./install.sh --browsers vivaldi,firefox --yes`)

**Windows (Command Prompt):**

```cmd
install.cmd
```

## 📦 Manual / Release Installation

Download from the [releases](https://github.com/Hawkynt/StreamCatch/releases) (or the latest
nightly):

| Component | File | How |
|---|---|---|
| Chrome, Vivaldi, Edge, Brave | `streamcatch-chromium-<v>.zip` | Unzip, open `chrome://extensions` (or `vivaldi://extensions`), enable *Developer mode*, click *Load unpacked*. |
| Chrome, Vivaldi, Edge, Brave | `streamcatch-chromium-<v>.crx` | With *Developer mode* on, drag onto the extensions page (use the ZIP on Windows/macOS Chrome without enterprise policy). |
| Firefox (128+) | `streamcatch-firefox-<v>.xpi` | Signed builds: open in Firefox. Unsigned builds: `about:debugging` → *This Firefox* → *Load Temporary Add-on*. |
| Companion (Linux / Windows / macOS) | `streamcatch-companion-<v>.py` | Requires Python 3.9+ (standard library only) and `ffmpeg` / `ffprobe` on `PATH`. Optional: `yt-dlp` on `PATH` for non-DRM site extraction. |

Or register Native Messaging manually for specific browsers:

```bash
python3 companion/streamcatch.py detect-browsers
python3 companion/streamcatch.py install-host --browsers vivaldi,firefox
```

CLI usage without a browser:

```bash
python3 companion/streamcatch.py probe "https://example.org/video/master.m3u8"
python3 companion/streamcatch.py download --url "https://example.org/video/master.m3u8" --container mkv --connections 8
python3 companion/streamcatch.py status
```

## 🖼️ Screenshots

| Toolbar popup | Downloads dashboard & speed charts |
|---|---|
| ![The toolbar popup](screenshots/popup.png) | ![Downloads dashboard with throughput charts and per-entry sparklines](screenshots/downloads-dashboard.png) |

| Track picker & stream naming | Site plugin catalog & batch episodes |
|---|---|
| ![The track picker and download manager](screenshots/manager.png) | ![Batch episode selection from a site plugin catalog](screenshots/catalog.png) |

| Per-domain filter rules & shared host chips | Interactive Template Builder |
|---|---|
| ![Per-domain filter rules](screenshots/filters.png) | ![Interactive Template Builder](screenshots/template-builder.png) |

| User site plugins manager | All open tabs batch queue |
|---|---|
| ![User JavaScript site plugins manager](screenshots/plugins.png) | ![Detected streams across all open browser tabs](screenshots/all-tabs.png) |

### Settings Backup & Import

![Settings backup and import](screenshots/backup.png)

## 🏗️ Architecture

### System overview

```mermaid
flowchart LR
  subgraph Browser["Browser Extension (Manifest V3)"]
    Sniff["webRequest + MAIN fetch/XHR Sniffer + All-Frames DOM Probe"]
    Domain["Pure Domain Engine (classify · parse · filter · templates · naming · protocol)"]
    BG["Background Worker (tab state · auto-download · dedup · UA policy)"]
    UI["UI (Popup · Track Picker · Catalog · Downloads Dashboard · Filters · Plugins)"]
    Sandbox["Isolated Plugin Sandbox (plugin-sandbox.html · null origin)"]
    Sniff --> BG
    BG <--> Domain
    UI <--> BG
    UI -. "postMessage RPC" .-> Sandbox
  end

  subgraph Bridge["Local Loopback & Autostart"]
    NM["Native Messaging Host (io.github.hawkynt.streamcatch)"]
    HTTP["HTTP 127.0.0.1:8770 (X-StreamCatch: 1 · Extension Origin Only)"]
  end

  subgraph Companion["companion/streamcatch.py (Python 3.9+ stdlib)"]
    Sched["DynamicPermitGate & AdaptiveConcurrencyController"]
    DL["MultiHostDownloader (Partitioned HLS/DASH · Range · AES-128)"]
    Probe["ffprobe First-Block Telemetry"]
    Meta["Metadata Lookup (TVmaze · IMDb Suggest · Wikidata)"]
    Mux["FFmpeg Multi-Container Muxer & Cover Art"]
    YTDLP["Optional yt-dlp (Non-DRM Only)"]
    Sched --> DL
    DL --> Probe
    DL --> Mux
    Meta --> Mux
  end

  BG -. "autostart" .-> NM
  NM -. "spawns" .-> Companion
  BG <--> HTTP
  HTTP <--> Companion
  Companion -. "optional" .-> YTDLP
```

### Adaptive download & metadata pipeline

```mermaid
sequenceDiagram
  participant Tab as Browser Tab
  participant Ext as StreamCatch Extension
  participant Comp as Local Companion
  participant Net as Media Hosters / Metadata APIs
  participant FF as FFmpeg / ffprobe

  Tab->>Ext: Stream URL + headers + page title/poster snapshot
  Ext->>Ext: Evaluate domain filter (types, audio count, height, codecs)
  opt Template preset + metadata lookup enabled
    Ext->>Comp: POST /metadata/lookup (title, pageUrl)
    Comp->>Net: TVmaze / IMDb suggest / Wikidata (public APIs)
    Net-->>Comp: Movie vs Show, year, localized DE/EN titles, poster
    Comp-->>Ext: Resolved metadata → apply preset to filename & stream names
  end
  Ext->>Comp: POST /jobs (dedup check, tracks, metadata, thumbnail, UA)
  Comp->>Net: Partitioned concurrent segments to temp staging (pause/resume supported)
  Net-->>Comp: First segment / range block
  Comp->>FF: ffprobe first block (codecs, bitrate, channels)
  FF-->>Comp: Live mediaInfo & speedHistory → updated in Downloads Dashboard
  opt Hoster HTTP 429 or bandwidth plateau
    Comp->>Comp: Scale back effective concurrency & record adjustReason
  end
  Comp->>FF: Strip dirty tags, embed source URL & cover art, mux MKV/MP4/AVI/…
  FF-->>Comp: Atomic rename to final resolved filename on disk
```

The extension's domain (`extension/src/domain`) has zero browser imports and is unit-tested directly
under Node; the background service worker, page probes and UI are thin adapters. The authoritative
specification is [docs/SPEC.md](docs/SPEC.md).

## ⚙️ Configuration

| Setting | Where | Default |
|---|---|---|
| Companion port | Popup footer & `--port` / `STREAMCATCH_PORT` | `8770` |
| Output directory | Manager settings & `--output-dir` / `STREAMCATCH_OUTPUT_DIR` | `~/Downloads/StreamCatch` |
| Default container | Track Picker & Filters → *Template Builder & Defaults* | `mkv` (`mkv`, `mp4`, `webm`, `mov`, `avi`, `ts`, `flv`) |
| Concurrency (file / host / jobs) | Manager → *Downloads* (live) & Filters defaults | `auto` / `auto` / `3` files |
| User-Agent spoofing | Manager → *Downloads* & Filters defaults | Clone current browser UA |
| Minimum size / duration / height | Filters (global & per-domain) | `256 KiB` / `10 s` / `0` |
| Audio stream count rule | Filters (global & per-domain) | `Any` (`none (0)`, `exact N`, `≥ N`, `≤ N`, `range`) |
| Codec / bitrate / channel filters | Per-Domain Filter Editor | Any (probed via first-block `ffprobe`) |
| Template preset & stream naming | Filters → *Template Builder & Defaults* & per-domain override | Built-in Movie/Show presets + custom user presets |
| Metadata cleaning & source URL | Track Picker & Filters defaults | Strip dirty tags ON, embed source URL ON |
| Thumbnails / cover art | Track Picker & Filters defaults | `none` (`website` or FFmpeg `generate` + optional `.jpg`) |

All fields, rules and wire endpoints are specified in [docs/SPEC.md](docs/SPEC.md).

## 🛡️ Security

- **Loopback-only companion** — listens exclusively on `127.0.0.1`, requires `X-StreamCatch: 1`,
  verifies `chrome-extension://` or `moz-extension://` origins, and rejects CORS preflights so web
  pages cannot probe or enqueue downloads.
- **No DRM circumvention** — streams declaring Widevine, PlayReady, FairPlay, Marlin or CENC DRM are
  flagged as `DRM (unsupported)` and refused by both the extension and companion.
- **Safe local paths** — filenames are sanitized across Linux, Windows and macOS rules (stripping
  path separators, control characters and Windows reserved device names) and confined to `outputDir`.

## ⚠️ Limitations

- **DRM-protected streams are unsupported.** Content protected by Widevine, PlayReady, FairPlay or
  other EME/CDM schemes cannot be decrypted or downloaded; StreamCatch flags those streams as
  `DRM (unsupported)` and skips them.
- **Live streams require explicit stop.** Non-DRM live HLS and dynamic DASH streams record
  continuously until the stream emits an end marker, hits an optional duration limit, or you click
  **Stop & Save** to finalize and mux the captured segments.
- **YouTube and custom players.** Sites that do not expose standard `.m3u8` / `.mpd` manifests rely
  on a user-installed `yt-dlp` binary on `PATH` and only work for non-DRM public streams.
- **Container capabilities.** `MKV`, `MP4` and `MOV` support embedded cover art and text subtitles;
  `AVI`, `TS` and `FLV` save thumbnails as `.jpg` sidecars and omit unsupported embedded subtitle
  tracks cleanly.

## 🛠️ Building & Testing

```bash
npm test                  # 81 node:test + 28 Python unittest cases (Node 22+, Python 3.9+, FFmpeg)
node tools/build.mjs      # dist/: unpacked Chromium & Firefox builds, CRX, ZIP, XPI, companion
bash tools/screenshots.sh # regenerate all 9 screenshots/*.png via headless Firefox
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for signing keys, CI and the merge train.

## 🤝 Contributing

Specification first ([docs/SPEC.md](docs/SPEC.md)), then a failing test, then the code. Pull requests
go through the merge train; [AGENTS.md](AGENTS.md) has the rules.

## 🆘 Getting Help

Open an [issue](https://github.com/Hawkynt/StreamCatch/issues) with your OS, browser version, stream
type (HLS, DASH or progressive) and the companion log output.

## ❤️ Support

If this project saves you time or money, consider supporting its development:

[![GitHub Sponsors](https://img.shields.io/badge/GitHub-Sponsor-EA4AAA?logo=githubsponsors)](https://github.com/sponsors/Hawkynt)
[![PayPal](https://img.shields.io/badge/PayPal-Donate-00457C?logo=paypal)](https://www.paypal.me/hawkynt)

## 📜 License

Licensed under LGPL-3.0-or-later — see [LICENSE](LICENSE).
