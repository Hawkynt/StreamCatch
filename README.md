# StreamCatch

[![License](https://img.shields.io/github/license/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/blob/main/LICENSE)
[![Language](https://img.shields.io/github/languages/top/Hawkynt/StreamCatch?color=8957D5)](https://github.com/Hawkynt/StreamCatch)

[![CI](https://github.com/Hawkynt/StreamCatch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hawkynt/StreamCatch/actions/workflows/ci.yml)
![Last Commit](https://img.shields.io/github/last-commit/Hawkynt/StreamCatch?branch=main)
![Activity](https://github.com/Hawkynt/StreamCatch/commit-activity/m/Hawkynt/StreamCatch)

[![Stars](https://img.shields.io/github/stars/Hawkynt/StreamCatch?color=FFD700)](https://github.com/Hawkynt/StreamCatch/stargazers)
[![Forks](https://img.shields.io/github/forks/Hawkynt/StreamCatch?color=008080)](https://github.com/Hawkynt/StreamCatch/network/members)
[![Issues](https://img.shields.io/github/issues/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/issues)
![Code Size](https://img.shields.io/github/languages/code-size/Hawkynt/StreamCatch?color=4CAF50)
![Repo Size](https://img.shields.io/github/repo-size/Hawkynt/StreamCatch?color=FF9800)

[![Release](https://img.shields.io/github/v/release/Hawkynt/StreamCatch)](https://github.com/Hawkynt/StreamCatch/releases/latest)
[![Nightly](https://img.shields.io/github/v/release/Hawkynt/StreamCatch?include_prereleases&sort=date&filter=nightly-*&label=nightly&color=FF9800)](https://github.com/Hawkynt/StreamCatch/releases)
[![Downloads](https://img.shields.io/github/downloads/Hawkynt/StreamCatch/total)](https://github.com/Hawkynt/StreamCatch/releases)

> A cross-browser media stream detector and multi-segment downloader for Chrome, Vivaldi, Edge, Brave
> and Firefox on Linux, Windows and macOS — pick exact video, audio and subtitle tracks, filter noise
> per domain, name files from the page title, and mux straight to MKV or MP4.

![The StreamCatch toolbar popup](screenshots/popup.png)

## 🧭 Vision

Saving a video stream from a webpage should not mean juggling raw `.ts` chunks, mystery `index.m3u8`
filenames, single-threaded transfers or manual FFmpeg commands. StreamCatch combines passive browser
stream detection with a fast, multi-connection local companion so you pick the exact video quality,
audio languages and subtitles you want and get one clean `.mkv` or `.mp4` on disk — without DRM
circumvention, telemetry or third-party cloud relays.

## ✨ Features

- **Multi-protocol & live stream detection** — passively detects progressive HTTP(S) media (MP4,
  WebM, MKV, audio), VOD and live sliding-window HLS (`.m3u8`, including standard RFC 8216 `AES-128`
  manifest-keyed segments), static and dynamic MPEG-DASH (`.mpd`) and subtitle tracks (WebVTT, SRT,
  TTML, ASS). Live recordings capture new segments continuously until you click **Stop & Save** (or
  the stream ends) and mux straight to MKV/MP4. Optional `yt-dlp` probing adds non-DRM adaptive
  streams on sites such as YouTube.
- **Exact track selection** — choose the video resolution/codec plus any combination of multiple audio
  tracks and multiple subtitle tracks before downloading.
- **Direct MKV and MP4 muxing** — remuxes selected video, audio and subtitle streams directly into
  `.mkv` or `.mp4` via FFmpeg with ISO 639 language metadata, track titles and `+faststart` for MP4.
- **Multi-segment, multi-host engine** — downloads HLS/DASH segments and HTTP byte-range slices in
  parallel across configurable per-job and per-host connection pools while running multiple jobs at
  once.
- **Per-domain and global filters** — save filter rules by hostname or wildcard (`*.example.com`) to
  skip short clips, small files, unwanted stream types, ad URLs and raw segment chatter.
- **Tab-title filename detection** — derives cross-platform safe filenames from JSON-LD, OpenGraph
  metadata and the tab title instead of opaque stream IDs (`index`, `master`, UUIDs, hex hashes).
- **One code base, every OS and browser** — Manifest V3 for Chromium-based browsers and Firefox,
  paired with a single-file standard-library Python companion running on Linux, Windows and macOS.

## 📦 Installation

Download from the [releases](https://github.com/Hawkynt/StreamCatch/releases) (or the latest
nightly):

| Component | File | How |
|---|---|---|
| Chrome, Vivaldi, Edge, Brave | `streamcatch-chromium-<v>.zip` | Unzip, open `chrome://extensions` (or `vivaldi://extensions`), enable *Developer mode*, click *Load unpacked*. |
| Chrome, Vivaldi, Edge, Brave | `streamcatch-chromium-<v>.crx` | With *Developer mode* on, drag onto the extensions page (use the ZIP on Windows/macOS Chrome without enterprise policy). |
| Firefox (128+) | `streamcatch-firefox-<v>.xpi` | Signed builds: open in Firefox. Unsigned builds: `about:debugging` → *This Firefox* → *Load Temporary Add-on*. |
| Companion (Linux / Windows / macOS) | `streamcatch-companion-<v>.py` | Requires Python 3.9+ (standard library only) and `ffmpeg` on `PATH`. Optional: `yt-dlp` on `PATH` for non-DRM site extraction. |

## 🚀 Quick start

Register the Native Messaging host once so Vivaldi, Chrome, Edge, Brave or Firefox **autostart** the
companion automatically whenever you open StreamCatch:

```bash
python3 companion/streamcatch.py install-host
```

(Or start it manually in a terminal with `python3 streamcatch.py serve --output-dir ~/Downloads/StreamCatch`.
Simple progressive MP4/WebM/audio/subtitle files can also be downloaded straight in the browser even
without the companion.)

Open any page with a video stream, click the **StreamCatch** toolbar icon, and either click **MKV** /
**MP4** for a one-click download or **Select tracks…** to pick resolution, audio languages,
subtitles and filename.

You can also probe or download straight from the terminal:

```bash
python3 streamcatch.py probe "https://example.org/video/master.m3u8"
python3 streamcatch.py download --url "https://example.org/video/master.m3u8" --container mkv --connections 8
python3 streamcatch.py status
```

## 🖼️ Screenshots

| Toolbar popup | Track picker & downloads | Domain filters |
|---|---|---|
| ![The toolbar popup](screenshots/popup.png) | ![The track picker and download manager](screenshots/manager.png) | ![Per-domain filter rules](screenshots/filters.png) |

## ⚙️ Configuration

| Setting | Where | Default |
|---|---|---|
| Companion port | Popup footer & `streamcatch.py serve --port` / `STREAMCATCH_PORT` | `8770` |
| Output directory | Manager settings & `--output-dir` / `STREAMCATCH_OUTPUT_DIR` | `~/Downloads/StreamCatch` |
| Default container | Track picker & settings | `mkv` |
| Concurrent downloads | Manager settings | `3` jobs |
| Connections per job / host | Manager settings | `8` per job, `6` per host |
| Minimum file size / duration | Domain Filters (global & per-domain) | `256 KiB` / `10 s` |
| Filename template | Manager settings | `{title}` |

All filter fields, filename rules and wire endpoints are specified in [docs/SPEC.md](docs/SPEC.md).

## 🛡️ Security

- **Loopback-only companion** — listens exclusively on `127.0.0.1`, requires the `X-StreamCatch: 1`
  header, verifies `chrome-extension://` or `moz-extension://` origins, and rejects CORS preflights so
  web pages cannot talk to it.
- **No DRM circumvention** — streams declaring Widevine, PlayReady, FairPlay, Marlin or CENC DRM are
  flagged as `DRM (unsupported)` and refused by both the extension and companion.
- **Safe local paths** — filenames are sanitized across Linux, Windows and macOS rules (stripping path
  separators, control characters and Windows reserved device names) and confined to `outputDir`.

## 🏗️ Architecture

```
┌──────────── browser (MV3) ────────────┐         HTTP 127.0.0.1:8770         ┌──── companion/streamcatch.py ────┐
│ webRequest sniffer + page probe       │ ── POST /probe · POST /jobs ──────► │ HLS / DASH / Range scheduler     │
│ domain/ (classify, parse, filter,     │ ◄── GET /jobs · GET /status ─────── │ per-host pools + AES-128 (HLS)   │
│          naming, DRM detection)       │                                     │ FFmpeg MKV/MP4 multi-track muxer │
│ ui/ (popup, track picker, filters)    │                                     │ optional yt-dlp (non-DRM only)   │
└───────────────────────────────────────┘                                     └──────────────────────────────────┘
```

The extension's domain (`extension/src/domain`) has zero browser imports and is unit-tested under
Node; the background service worker, page probe and UI are thin adapters. The full specification is
[docs/SPEC.md](docs/SPEC.md).

## ⚠️ Limitations

- **DRM-protected streams are unsupported.** Content protected by Widevine, PlayReady, FairPlay or
  other EME/CDM schemes cannot be decrypted or downloaded; StreamCatch flags those streams as
  `DRM (unsupported)` and skips them.
- **Live streams require explicit stop.** Non-DRM live HLS and dynamic DASH streams record
  continuously until the stream emits an end marker, hits an optional duration limit, or you click
  **Stop & Save** to finalize and mux the captured segments.
- **YouTube and custom players.** Sites that do not expose standard `.m3u8` / `.mpd` manifests rely on
  a user-installed `yt-dlp` binary on `PATH` and only work for non-DRM public streams.
- **Container codec compatibility.** MKV accepts nearly all modern video, audio and subtitle codecs
  with lossless stream copy. MP4 converts text subtitles (`srt`/`vtt`) to `mov_text`; non-MP4 codecs
  may require choosing MKV or enabling transcode fallback.

## 🛠️ Building

```bash
npm test                 # node:test + Python unittest (requires Node 22+, Python 3.9+, FFmpeg)
node tools/build.mjs     # dist/: unpacked Chromium & Firefox builds, CRX, ZIP, XPI, companion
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
