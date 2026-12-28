# Agent guide — StreamCatch

Working agreement for **all** contributors in this repository. These rules are not optional.

## What this is

A WebExtension (Manifest V3, one source tree for Chromium-based browsers and Firefox) paired with
`streamcatch`, a cross-platform local companion in standard-library Python. The extension passively
detects media streams on the active tab, filters out noise using per-domain rules, derives readable
filenames from tab and page metadata, lets the user pick exact video, audio and subtitle tracks, and
hands download jobs to the local companion. The companion downloads segments concurrently across
connections and hosts, decrypts standard RFC 8216 HLS AES-128 clear-key segments, and muxes selected
tracks directly into `.mkv` or `.mp4` through FFmpeg.

**[`docs/SPEC.md`](docs/SPEC.md) is the specification and is authoritative.** When code and spec
disagree, the spec wins unless the spec is being revised in the same change. Use its ubiquitous
language (§2): companion, stream candidate, variant, rendition, track selection, domain filter,
filename template, download job, segment, mux container, DRM marker.

## Layout

| Path | What |
|---|---|
| `extension/src/domain/` | Pure domain: stream classification, HLS/DASH manifest parsing, DRM marker detection, per-domain filters, filename derivation, API contract. No browser API, no I/O. |
| `extension/src/background/` | Service worker / event page: `webRequest` stream sniffer, tab state, companion client, popup/manager messaging. |
| `extension/src/page/` | On-demand page probe reading title metadata (`og:title`, JSON-LD, headings) and `<video>`/`<audio>`/`<track>` elements. |
| `extension/src/ui/` | Toolbar popup, full track picker & download queue manager, and per-domain filter editor (demo mode for screenshots). |
| `companion/streamcatch.py` | Local companion: loopback HTTP API, multi-segment/multi-host downloader, RFC 8216 AES-128 segment decryption, FFmpeg MKV/MP4 muxer, optional `yt-dlp` non-DRM extractor fallback. One file, Python 3.9+ stdlib only. |
| `tools/` | Build (`build.mjs`), manifest per target, ZIP writer, CRX3 packer, screenshots. |
| `tests/` | `*.test.mjs` (node:test) and `test_*.py` (unittest). |

## Commits

- One concern per commit. Every subject line starts with a prefix: `+` added · `-` removed ·
  `*` changed · `#` bug fixed · `!` critical to-do. Never start with "fix"/"changed"/"modified".
- Commits and tags are signed.

## The loop

1. Spec first (`docs/SPEC.md`), then the failing test, then the code. `npm test` green before every
   commit; `node tools/build.mjs` must succeed.
2. Push a working branch, open a pull request to `main`. Never push to `main`: the merge train is the
   only way in (see CONTRIBUTING.md).
3. Stable releases are manual — never cut one unless explicitly asked.

## Rules that are easy to break

- **The domain stays pure.** `extension/src/domain` imports nothing from the browser and is tested
  under Node.
- **No DRM circumvention.** Streams carrying DRM markers (Widevine, PlayReady, FairPlay, EME/CDM)
  are detected, marked as DRM-protected and refused. Never add CDM extraction or DRM bypass code.
- **No runtime package dependencies** in the extension, the companion or the tools. The companion
  invokes the user's `ffmpeg` (and optionally `yt-dlp` when installed) as external binaries.
- **Loopback-only companion.** The companion listens on `127.0.0.1` only, requires `X-StreamCatch: 1`,
  and rejects web origins (never answers CORS preflight).
- **Cross-platform paths and naming.** Filenames must be safe on Linux, Windows (including reserved
  device names) and macOS.

## Sourcing an implementation

Work down the house ladder (licence-compatible source → clean-room from an incompatible one →
reference material → trusted write-ups → agreement of untrusted sources) and record the rung in the
commit body and in SPEC §11. Constants and field names are copied exactly. Whatever the rung, the
result must agree with an oracle or with real data.

## README & repo conventions

The README follows the house frame enforced by `Hawkynt/RepositoryTemplate/repo-readme@v1` (GUI
mode: hero image and a Screenshots section). Screenshots are generated from the UI's demo mode by
`tools/screenshots.sh`; change the demo data, not the PNGs by hand. License: LGPL-3.0-or-later.
