# StreamCatch — specification

This document is authoritative. The README summarizes it; code and tests follow it. A behaviour that
is not written here is not promised.

## 1. Purpose

A cross-browser WebExtension (Manifest V3 for Chromium-based browsers — Chrome, Vivaldi, Edge, Brave,
Opera — and Firefox) paired with a cross-platform local companion (`streamcatch`, Linux, Windows and
macOS) that:

1. passively detects media streams (progressive HTTP(S), HLS, MPEG-DASH, standalone audio and
   subtitles) loaded by the active browser tab;
2. filters unwanted media (short clips, small files, raw segment noise, blocked stream types, ad
   URLs) using global defaults and per-domain rules stored in the browser;
3. derives clean, cross-platform filenames from page metadata and the tab title instead of opaque
   stream IDs;
4. lets the owner inspect variants and choose exact video, audio (multiple) and subtitle (multiple)
   tracks, container format (`mkv` or `mp4`), output filename and connection concurrency;
5. downloads segments and byte ranges concurrently across multiple connections and multiple hosts in
   the local companion, decrypts standard RFC 8216 HLS `AES-128` manifest-keyed segments, and muxes
   all selected tracks directly into `.mkv` or `.mp4` through FFmpeg;
6. optionally queries a user-installed `yt-dlp` binary for non-DRM adaptive streams on sites such as
   YouTube whose playback URLs are assembled outside standard `.m3u8` / `.mpd` manifests.

**Explicit DRM boundary.** StreamCatch does **not** circumvent, bypass or decrypt Digital Rights
Management (Widevine, PlayReady, FairPlay, Marlin, EME/CDM). Streams carrying DRM markers are
flagged as DRM-protected in the UI and rejected by both the extension domain and the companion.

## 2. Ubiquitous language

| Term | Meaning |
| --- | --- |
| **Companion** | `streamcatch`, the local Python 3.9+ process listening on `127.0.0.1:8770`. It probes manifests, runs concurrent segment/range downloads, decrypts RFC 8216 AES-128 HLS segments and muxes tracks through FFmpeg. |
| **Stream candidate** | A media URL observed in a tab (`webRequest` or page DOM probe) before or after manifest expansion: progressive video/audio, HLS master/media playlist, DASH MPD, or subtitle file. |
| **Stream type** | One of `hls`, `dash`, `progressive`, `audio`, `subtitle`, `segment`, `extractor`. |
| **Variant** | One selectable video (or muxed A/V) rendition inside an HLS master playlist, DASH MPD, or extractor result: resolution, framerate, bandwidth, codecs, URL. |
| **Rendition** | One selectable non-video track: an audio track (`language`, `name`, `channels`, `codec`, `url`, `default`) or a subtitle track (`language`, `name`, `format`, `url`, `default`). |
| **Track selection** | The owner's explicit choice for a download job: one video variant (or none for audio-only), zero or more audio renditions, zero or more subtitle renditions, output `container` (`mkv` \| `mp4`), output `filename`, and concurrency settings. |
| **Domain filter** | A filter rule set attached to a hostname or wildcard (`example.com`, `*.example.com`) overriding the global filter defaults. |
| **Filename template** | A pattern (default `{title}`) expanding tab/page metadata into a filesystem-safe basename. |
| **Download job** | One queued or active transfer managed by the companion: states `queued`, `probing`, `downloading`, `recording`, `muxing`, `done`, `failed`, `cancelled`, with live byte/segment/speed/ETA progress. |
| **Segment** | Either one HLS/DASH media chunk or one HTTP `Range` slice of a progressive file. |
| **Mux container** | Final output container written to disk: `mkv` (Matroska, default — accepts all common codecs and subtitle formats with stream copy) or `mp4` (MPEG-4 Part 14). |
| **DRM marker** | Manifest or response metadata declaring Widevine, PlayReady, FairPlay, Marlin, or non-clear-key CENC encryption. Marks a candidate `drm: true` and forbids downloading. |
| **Built-in provider** | A site scraper shipped with StreamCatch that implements the §12.1 plugin contract in pure domain code: `builtin-serienstream` and `builtin-animeloads` next to `builtin-jsonld`. All built-ins share one master enable setting. |
| **Host link** | A `serienstream.to` episode page `<button class="link-box">` offering one video host (`data-provider-name`) in one language (`data-language-label`) behind a `/r?t=<token>` play URL. |
| **Download group** | An anime-loads.org release-group tab (`a[href="#download_<n>"]`) bundling the episodes of one series in one resolution and language; every row carries an encoded row reference and hoster icons. |
| **Row encoding** | The base64 JSON tuple `["media", slug, "downloads", group, row]` identifying one anime-loads episode row in the captcha and link protocol. |
| **Leave token** | An anime-loads `ajax/captcha` `links[].link` value resolved through `GET /leave/<token>?rnd=<n>` to the host download page or a direct media URL. |

## 3. Stream detection

The extension passively observes network traffic per tab across **all frames** (top document and
nested `<iframe>` players) via `webRequest` (`onBeforeRequest`, `onSendHeaders`, `onHeadersReceived`),
sniffs `#EXTM3U` / `<MPD` signatures from read-only `fetch`/`XMLHttpRequest` manifest responses so
extensionless or disguised-MIME playlists are detected generically, and runs an on-demand all-frames
page probe (`src/page/probe.js`, `allFrames: true`) to read title metadata and
`<video>`/`<audio>`/`<track>` elements.

### 3.1 Classification rules

A candidate is classified by HTTP `Content-Type`, `Content-Disposition` filename, `Content-Range`
media transfer headers, URL path extension, and query-parameter hints (`mime=`, `format=`, `type=`):

| Stream type | Content-Type / header signals | URL signals |
| --- | --- | --- |
| `hls` | `application/vnd.apple.mpegurl`, `application/x-mpegurl`, `audio/mpegurl`, or `#EXTM3U` body signature | `.m3u8`, or query hint `m3u8`/`hls` |
| `dash` | `application/dash+xml`, or `<MPD` body signature | `.mpd`, or query hint `mpd`/`dash` |
| `progressive` | `video/*` (excluding raw `video/mp2t`), `Content-Disposition` video filename, or `application/octet-stream` with `Content-Range` total ≥ 1 MiB | `.mp4`, `.m4v`, `.webm`, `.mkv`, `.mov`, `.flv`, `.ogv`, or `mime=video/*` |
| `audio` | `audio/*` (excluding `mpegurl`), `Content-Disposition` audio filename | `.m4a`, `.mp3`, `.aac`, `.opus`, `.ogg`, `.flac`, `.wav`, or `mime=audio/*` |
| `subtitle` | `text/vtt`, `application/x-subrip`, `application/ttml+xml`, `text/x-ssa` | `.vtt`, `.srt`, `.ttml`, `.dfxp`, `.ass`, `.ssa` |
| `segment` | `video/mp2t`, `video/iso.segment` | `.ts`, `.m4s`, `.cmfv`, `.cmfa`, `.fmp4`, or URLs matching `/seg[-_]?\d+` / `range=` |

- **Disguised extensions:** When a stream is positively identified by `Content-Type`, body signature
  (`#EXTM3U` / `<MPD`), or `Content-Disposition` (marked `confirmedByHeader: true`), `blockedExtensions`
  in filters does not reject it even if the CDN URL ends in `.png`, `.jpg`, `.txt`, or no extension.
  Likewise, HLS media segments with disguised extensions (`.jpg`, `.png`, `.html`, none) are staged
  as MPEG-TS or fMP4 according to `#EXT-X-MAP` rather than their URL extension.
- **Iframe headers:** When a request originates from a nested iframe (`frameId > 0`), the captured
  `Referer` and `Origin` (falling back to the request's `initiator` / `documentUrl` if absent) are
  preserved per stream candidate so the companion fetches from the player's own referer context.

- **Given** a tab has detected an `hls` or `dash` manifest on the same page, **when** `hideSegmentsWhenManifestPresent`
  is enabled (default `true`), **then** raw `segment` entries are hidden from the default candidate list
  so the user sees the stream once instead of hundreds of `.ts` / `.m4s` chunks.
- **Given** the same normalized URL is requested multiple times in a tab (e.g. range seeks), **then**
  the candidate is deduplicated in place and its observed `sizeBytes` (from `Content-Length` or
  `Content-Range` total `/<total>`), `headers` and `lastSeen` are updated.
- Captured per-request headers forwarded to the companion are strictly limited to playback-relevant
  headers: `Cookie`, `Referer`, `Origin`, `User-Agent`, `Authorization`.

### 3.2 HLS parsing (RFC 8216)

- Master playlists (`#EXT-X-STREAM-INF`): extract each variant (`bandwidth`, `averageBandwidth`,
  `width`, `height`, `frameRate`, `codecs`, `audioGroup`, `subtitlesGroup`, resolved absolute `url`)
  and every `#EXT-X-MEDIA` rendition (`type: AUDIO | SUBTITLES | CLOSED-CAPTIONS`, `groupId`,
  `language`, `name`, `default`, `autoselect`, `channels`, resolved `url`).
- Media playlists (`#EXTINF`): sum segment durations into `durationSeconds`, extract `#EXT-X-MAP`
  initialization URI, `#EXT-X-MEDIA-SEQUENCE` (default `0`), `#EXT-X-TARGETDURATION`, `#EXT-X-BYTERANGE`,
  `#EXT-X-KEY` entries (`method`, `uri`, `iv`, `keyformat`), and resolved segment URLs.
- **Live detection:** A media playlist without `#EXT-X-ENDLIST` (and not `#EXT-X-PLAYLIST-TYPE:VOD`)
  is marked `isLive: true` with `targetDuration` (seconds, default `4`). A master playlist's live
  status is resolved when probing its variant media playlist.
- **Encryption handling:**
  - `METHOD=NONE`: unencrypted.
  - `METHOD=AES-128` with a clear-key `URI` and no DRM `KEYFORMAT`: standard RFC 8216 transport
    encryption (`encrypted: "aes-128"`, `drm: false`). Per RFC 8216 §5.2, when `IV` is absent, the
    16-byte big-endian media sequence number is used as the AES-128-CBC IV; PKCS#7 padding is
    stripped after decryption.
  - `METHOD=SAMPLE-AES`, `SAMPLE-AES-CTR`, `SAMPLE-AES-CENC`, or any `KEYFORMAT` referencing FairPlay
    (`com.apple.streamingkeydelivery`), Widevine (`urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed`),
    PlayReady (`com.microsoft.playready`) or unknown DRM schemes: marked `drm: true` with `drmReason`
    naming the scheme. Downloading is refused.

### 3.3 MPEG-DASH parsing (ISO/IEC 23009-1)

- Parses `<MPD>` XML (`mediaPresentationDuration` ISO-8601 `PT#H#M#.#S` into `durationSeconds`,
  `type="dynamic"` into `isLive: true`, `minimumUpdatePeriod` into `refreshSeconds`),
  `<Period>`, `<AdaptationSet>` (`contentType` / `mimeType` / `lang` / `label`), `<Representation>`
  (`id`, `bandwidth`, `width`, `height`, `frameRate`, `codecs`), `<BaseURL>`, `<SegmentTemplate>`
  (`initialization`, `media`, `timescale`, `duration`, `startNumber`, `<SegmentTimeline>` with
  `<S t d r>`), `<SegmentList>`, and `<SegmentBase>`.
- Template tokens `$RepresentationID$`, `$Bandwidth$`, `$Number$`, `$Number%0Nd$`, `$Time$` and `$$`
  are expanded per ISO/IEC 23009-1 §5.3.9.4.4.
- **DRM detection:** Any `<ContentProtection>` element whose `schemeIdUri` (case-insensitive) matches
  a DRM UUID — Widevine (`edef8ba9-79d6-4ace-a3c8-27dcd51d21ed`), PlayReady
  (`9a04f079-9840-4286-ab92-e65be0885f95`), FairPlay (`94ce86fb-07ff-4f43-adb8-93d2fa968ca2`),
  Marlin (`5e629af5-38da-4063-8977-97ffbd9902d4`), Adobe Primetime (`f239e769-efa3-4850-9c16-a903c6932efb`),
  or `urn:mpeg:dash:mp4protection:2011` (`cenc` / `cbcs` / `cens` / `cbc1`) — marks the stream
  `drm: true` with `drmReason`. Downloading is refused.

### 3.4 Optional site extractor (`yt-dlp`)

Sites such as YouTube assemble adaptive streams via dynamic player APIs rather than static `.m3u8`
or `.mpd` responses. When the owner enables extractor probing (on by default when `yt-dlp` is found
on `PATH`), the companion exposes `POST /probe` which runs `yt-dlp --dump-single-json --no-playlist`
for the tab's URL:

- Converts available non-DRM formats into the same `variants`, `audioTracks` and `subtitleTracks`
  structure used by HLS and DASH.
- **Given** the extractor metadata marks `_has_drm` or `has_drm: true` on the entry or on a format,
  **then** those formats (or the whole stream) are flagged `drm: true` and cannot be downloaded.
- When `yt-dlp` is not installed, `/probe` returns `{ available: false, reason: "yt-dlp not found" }`
  without failing normal HLS, DASH and progressive detection.

## 4. Per-domain and global filters

Filter rules live in `storage.local` (`filterConfig`) and consist of a `global` rule plus an ordered
map of per-domain rules (`domains`), keyed by lowercase hostname or wildcard (`example.com`,
`*.example.com`).

### 4.1 Rule fields

| Field | Type | Default (`global`) | Meaning |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | If `false`, stream detection is muted on matching domains. |
| `minSizeBytes` | `number` | `262144` (256 KiB) | Reject progressive/audio candidates whose known `sizeBytes > 0` is below this threshold. Manifests (`hls`, `dash`) and `subtitle` tracks are exempt from raw manifest byte-size checks (a 4 KiB `.m3u8` represents a 2 GB video). |
| `minDurationSeconds` | `number` | `10` | Reject candidates whose known `durationSeconds > 0` is below this threshold. |
| `allowedTypes` | `string[]` | `["hls", "dash", "progressive", "audio", "subtitle", "extractor"]` | Candidate `streamType` must be in this list. |
| `blockedExtensions` | `string[]` | `["gif", "webp", "png", "jpg", "jpeg", "svg", "ico", "woff2"]` | Reject URLs ending in these extensions. |
| `blockedUrlPatterns` | `string[]` | `["doubleclick\\.net", "googlesyndication", "/ads/", "adserver", "beacon", "pixel", "preroll"]` | Case-insensitive regular expressions (invalid regexes fall back to literal substring match); matching URLs are rejected. |
| `hideSegmentsWhenManifestPresent` | `boolean` | `true` | Hide raw `segment` entries when the tab has at least one `hls` or `dash` manifest. |
| `requireVideo` | `boolean` | `false` | When `true`, reject audio-only and subtitle-only candidates. |
| `allowedVideoCodecs` | `string[]` | `[]` | Optional normalized video codec allowlist (e.g. `["h264", "hevc", "av1"]`) evaluated against manifest or first-block `ffprobe` telemetry. |
| `allowedAudioCodecs` | `string[]` | `[]` | Optional normalized audio codec allowlist (e.g. `["aac", "eac3", "ac3", "opus"]`). |
| `minBitrateKbps` | `number` | `0` | Minimum overall/video bitrate in kbps (`0` = no floor). |
| `minAudioChannels` | `number` | `0` | Minimum audio channel count (e.g. `2` for stereo, `6` for 5.1, `0` = no floor). |
| `templatePresetId` | `string` | `""` | Optional template preset ID applied automatically for downloads on this domain. |
| `minAudioTracks` | `number \| null` | `null` | Minimum required audio track count (`0` for none, `1` for ≥ 1, `2` for ≥ 2, `null` = no lower bound). Legacy `requireAudio: true` maps to `minAudioTracks: 1` when `minAudioTracks` is unset. |
| `maxAudioTracks` | `number \| null` | `null` | Maximum allowed audio track count (`0` with `minAudioTracks: 0` = no audio; equal `min`/`max` = exact count e.g. exactly 1 or 2 audio streams; `null` = no upper bound). |
| `requireAudio` | `boolean` | `false` | Legacy shorthand equivalent to `minAudioTracks: 1` when `minAudioTracks` is unset. |
| `minHeight` | `number` | `0` | Minimum video height in pixels (e.g. `240`, `720`, `1080`). Candidates with known maximum variant height below `minHeight` are rejected. |
| `autoDownload` | `boolean` | `false` | Opt-in per-domain rule: when `true` and a newly detected stream passes this domain's filter, is non-DRM, non-live, and not already queued, StreamCatch serializes per-page probing, probes it, and queues a download using the domain's ordered preferences and filename template. Master and child variant URLs and target `(filename, container)` are deduplicated so the same episode is never auto-queued twice. |
| `hideDrm` | `boolean` | `false` | When `false` (default), DRM streams stay visible with a `DRM (unsupported)` badge so the owner knows why a stream cannot be saved; when `true`, they are hidden. |

### 4.2 Domain matching and inheritance

- **Given** page hostname `watch.sub.example.com`, **when** resolving effective rules, **then** exact
  match (`watch.sub.example.com`) wins over the most specific wildcard (`*.sub.example.com`, then
  `*.example.com`), which overrides only the fields explicitly set on that domain rule; unset fields
  inherit from `global`.
- **Shared multi-domain rules:** A single filter rule (including its stream types, quality/codec
  thresholds, default languages, auto-download flag, and bound template preset) may apply to
  multiple hostnames/wildcards (`rule.domains: string[]`, e.g. `["*.site-a.example", "mirror.site-b.example"]`).
  `resolveEffectiveFilter` scores every host pattern on every rule so exact matches still outrank
  wildcards, and returns both `matchedPattern` and `matchedRuleKey`. Multi-value fields (hosts,
  stream languages, codecs, resolutions) are configured via chip pickers instead of raw
  comma-separated text entry.
- **Given** a filter rejects a candidate, **then** `evaluateFilter(candidate, effectiveRule, context)`
  returns `{ accepted: false, reason }` (e.g. `"below minimum size (120 KiB < 256 KiB)"`,
  `"below minimum duration (4s < 10s)"`, `"blocked stream type: segment"`, `"matched blocked pattern: /ads/"`,
  `"domain muted"`). The UI offers a "Show filtered" toggle displaying rejected candidates and their
  exact reason so the owner can refine a domain rule in one click.
- **Automatic first-block inspection for internal filters:** When an active global or per-domain rule
  filters on stream internals (`allowedVideoCodecs`, `allowedAudioCodecs`, `minBitrateKbps`,
  `minAudioChannels`, `minHeight`, `minDurationSeconds`, `requireVideo`, or audio track count) and
  the detected candidate does not yet carry those fields, the background worker automatically probes
  the manifest and/or the first blocks (`Range: bytes=0-524287` on progressive URLs or first segment
  on HLS/DASH via `POST /probe` with `probeSample: true`), merges `mediaInfo`, re-evaluates the
  filter, and updates the tab badge and stream list immediately.

## 5. Filename auto-detection

StreamCatch never defaults to opaque stream IDs (`index.m3u8`, `master.mpd`, `playlist`, `chunklist`,
`a8f9c2e1...`, UUIDs) when a human-readable page title exists.

### 5.1 Resolution ladder

`deriveFilename({ pageMeta, tabTitle, contentDisposition, url, resolution, domain, template, now })`:

1. **Page metadata title** (from on-demand `probe.js`): first non-empty meaningful string from
   JSON-LD `VideoObject.name`, `<meta property="og:title">`, `<meta name="twitter:title">`, or
   closest `<h1>` above the active `<video>`.
2. **Tab title** (`tab.title`), cleaned by stripping leading notification counts (`(3) `) and
   trailing site suffixes separated by ` - `, ` | `, ` — `, ` · `, ` :: ` when the right-hand part
   matches the domain/brand or common site names (`YouTube`, `Vimeo`, `Twitch`, `Dailymotion`, etc.).
3. **`Content-Disposition` filename**, unless it is classified as an opaque stream ID.
4. **URL path basename** (extension stripped), unless it is classified as an opaque stream ID.
5. **Fallback**: `<domain>-<yyyy-mm-dd-hhmm>`.

- **Pause & Resume (`POST /jobs/<id>/pause`, `POST /jobs/<id>/resume`):** Pausing a queued or
  downloading job closes active sockets immediately without cancelling, preserves all already
  downloaded segments/chunks on disk, transitions `state` to `"paused"` (keeping `metadataEditable:
  true`), and resumes cleanly from the remaining segments/chunks when resumed.
- **Originating-page snapshot:** Each detected candidate snapshots its originating tab's URL, title
  and DOM metadata at detection time (`selectFilenameContext`). During async auto-download probing,
  fast navigation to another page never replaces the originating page's filename; live DOM metadata
  is merged only when the tab is still on the same URL.
- **Temp-first download, parallel metadata resolution & atomic final rename:** Downloads begin
  immediately into a per-job temporary staging directory (`.streamcatch-tmp/<job_id>/`) and mux
  into a temporary output file (`.streamcatch-<job_id>.part.<container>`). Online metadata lookup
  (`metadataQuery`) and first-block `ffprobe` telemetry (`mediaInfo`) run in parallel with chunk
  downloading and automatically update the target filename and MKV/MP4 stream names/languages
  (filling codec/channel/resolution and localized title tokens) without overwriting any field the
  user manually edited via `POST /jobs/<id>/metadata`. Once downloading, metadata resolution, and
  muxing succeed, the temporary file is atomically renamed to the final resolved output filename.

### 5.2 Stream-ID detector

A candidate basename is classified as an **opaque stream ID** (and rejected in favour of higher
priority titles or fallback) if, case-insensitively:
- it equals a generic manifest/chunk token: `index`, `master`, `playlist`, `manifest`, `stream`,
  `video`, `audio`, `media`, `chunklist`, `prog_index`, `videoplayback`, `watch`, `embed`, `player`,
  `init`, `segment`, `chunk`;
- it matches a UUID (`8-4-4-4-12` hex);
- it is purely numeric (`^\d+$`), or a hex/alphanumeric token of length ≥ 12 with no spaces and high
  digit/hex ratio (e.g. `seg_00042`, `a9f4c28e11b0d7e3`, `v1_720p_93847123`).

### 5.3 Cross-platform sanitization, title cleaning and templates

- Optional **title cleaning** (`cleanTitle`, enabled by default): strips common release/format clutter
  such as bracketed tags (`[1080p]`, `[SubGroup]`), technical tokens (`x264`, `x265`, `HEVC`, `AV1`,
  `WEB-DL`, `WEBRip`, `BluRay`, `HDTV`, `DDP5.1`, `AAC`, `10bit`), trailing `-GroupName` suffixes,
  and dot/underscore word separators.
- Generic episode metadata parser extracts `{show}`, `{season}` and `{episode}` from standard
  patterns in titles or URLs (`S04E01`, `4x01`, `Season 4 Episode 1`, `Staffel 4 Episode 1`,
  `/season-4/episode-1`).
- Template tokens: `{title}`, `{name}`, `{showname}`, `{show}`, `{season}`, `{episode}`,
  `{episodename}`, `{year}`, `{domain}`, `{resolution}`, `{width}`, `{height}`, `{vcodec}` (`h264`,
  `hevc`, `av1`, `vp9`), `{acodec}` (`aac`, `opus`, `ac3`, `eac3`), `{channels}` (`5.1`, `2.0`),
  `{bitrate}`, `{fps}`, `{lang}`, `{date}`, localized title tokens (`{ger-name}`, `{eng-name}`,
  `{ger-showname}`, `{eng-showname}`, `{ger-episodename}`, `{eng-episodename}`), and optional
  trailing `{ext}` (stripped from basename before muxing so extensions are never doubled).
- **Field format, language alias & length modifiers (`:` syntax):**
  - Numeric fields (`{year}`, `{season}`, `{episode}`, `{width}`, `{height}`, `{fps}`) accept a
    zero-padding format after `:` (e.g. `{year:0000}`, `{episode:00}`, `{season:000}`).
  - Text fields (`{name}`, `{showname}`, `{show}`, `{episodename}`, `{title}`, etc.) accept a
    language/region alias and/or maximum character length separated by `,` after `:` (e.g.
    `{name:ger}`, `{name:15}`, `{name:us,15}`, `{episodename:ger,20}`). Language/region aliases
    (`ger`/`deu`/`de`, `eng`/`en`/`us`/`uk`, `fra`/`fr`, `spa`/`es`, `jpn`/`jp`, `ita`/`it`, etc.)
    select the localized title from online metadata databases, and lengths shorten longer strings
    using an ellipsis (`…`).
- **Template Presets (Movie + Show), Domain Binding & Stream Naming:** A preset stores separate
  templates for **Movie** vs. **Show / Episode** items: output `filename`, container `title`,
  `videoTitle`, `videoLanguage`, and ordered per-track `audioRules` / `subtitleRules`
  (`[{ language, title }]`, e.g. Track 1 `deu` → `{name:ger}` / `{episodename:ger}`, Track 2 `eng`
  → `{name:us}` / `{episodename:us}`). Presets and fallback filename templates can be configured
  globally or bound directly to specific domains / wildcards.
- **Interactive Template Builder:** Provides syntax-colored token & modifier highlighting,
  context-aware `{` and `:` live autocomplete with tooltips and rendered samples from fetched/demo
  videos, preset management, domain binding controls, and live preview.
- Numeric zero-padding specifiers (`{episode:00}` -> `01`, `{season:00}` -> `04`) are supported.
  Empty optional tokens collapse surrounding brackets/parentheses/dots cleanly (e.g.
  `"{title} [{resolution}]"` with no resolution becomes `"{title}"`).

### 5.4 Ordered track preferences

- Stored in `storage.local` (`settings.preferences`):
  - `preferredResolutions`: ordered list (default `["2160p", "1080p", "720p", "480p"]`); selects the
    first matching video variant height, falling back to the highest available variant.
  - `preferredAudioLanguages`: ordered 3-letter ISO 639-2 list (default `["deu", "eng"]`); auto-selects
    matching audio tracks in priority order (or all matching tracks when `selectAllPreferredAudio` is
    enabled).
  - `preferredSubtitleLanguages`: ordered 3-letter ISO 639-2 list (default `["deu", "eng"]`).
- Illegal filesystem characters (`< > : " / \ | ? *` and ASCII control chars `0x00–0x1F`) are
  replaced with a single space or `-`; consecutive whitespace collapses to one space; leading/trailing
  dots and spaces are stripped (Windows requirement).
- Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, any case)
  get a `_` suffix (`CON_`).
- Basename is truncated to at most 180 UTF-8 code points (preserving room for `.mkv` / `.mp4` and
  duplicate counters ` (2)`).

## 6. Track selection, metadata, thumbnails and multi-container muxing

- Every download job specifies:
  - `container`: `"mkv"` (default), `"mp4"`, `"webm"`, `"mov"`, `"avi"`, `"ts"`, or `"flv"`.
  - `video`: optional selected variant (`{ url, type, codecs, width, height, language?, title?, initUrl?, segments?, key?, headers? }`).
  - `audio`: array of zero or more selected audio tracks (`{ url, type, language?, title?, codec?, initUrl?, segments?, key?, headers? }`).
  - `subtitles`: array of zero or more selected subtitle tracks (`{ url, format?, language?, title?, segments?, headers? }`).
  - `videoLanguage`: optional 3-letter ISO 639-2 language tag applied to `-metadata:s:v:0 language=<iso639>`.
  - `videoAudioLanguage`: optional 3-letter ISO 639-2 language tag applied to muxed video audio when no separate audio tracks are selected.
  - `metadata`: optional `{ stripExisting?: boolean, title?: string, videoTitle?: string, sourceUrl?: string, embedSourceUrl?: boolean, comment?: string }`:
    - When `stripExisting: true` (default for clean muxing), FFmpeg passes `-map_metadata -1` and clears inherited stream titles so release-group/encoder clutter inside source streams is removed.
    - Sets container `-metadata title=<title>`, video stream `-metadata:s:v:0 title=<videoTitle>`, and when `embedSourceUrl` is true with a `sourceUrl`, embeds `-metadata purl=<sourceUrl>` and `-metadata comment="Source: <sourceUrl>"` (appending custom `comment` if provided).
  - `thumbnail`: optional `{ mode: "none" | "website" | "generate", url?: string, timestampSeconds?: number, embed?: boolean, saveSidecar?: boolean }`:
    - `"website"`: fetches the page's poster/`og:image`/`twitter:image` thumbnail URL (falling back to `"generate"` if fetching fails when `fallbackGenerate` is true).
    - `"generate"`: extracts a JPEG frame from the downloaded video via FFmpeg (`-ss <ts> -vframes 1`).
    - Embeds cover art in containers that support it (`mkv` via `-attach cover.jpg`, `mp4`/`mov` via `-disposition:v:1 attached_pic`), and writes a sidecar `<filename>.jpg` when `saveSidecar: true` or when the container (`avi`, `webm`, `ts`, `flv`) does not support embedded cover art.
  - At least one of `video`, `audio`, or `subtitles` must be selected.
- **FFmpeg command construction (`build_mux_command`):**
  - Inputs: video (if selected), each audio track in order, each subtitle track in order, plus cover image input for `mp4`/`mov` when embedding a thumbnail.
  - Stream mapping: explicit `-map` for every input stream (`-map 0:v:0?`, `-map 0:a?` only when no
    separate audio tracks are selected or when the owner keeps muxed audio, `-map <i>:a:0` for each
    selected audio track, `-map <j>:s:0` for each selected subtitle track on subtitle-capable
    containers: `mkv`, `mp4`, `mov`, `webm`).
  - Default codec handling: `-c:v copy -c:a copy` (zero quality loss, fast remux). Subtitle codec:
    `srt` (`mkv`), `mov_text` (`mp4`/`mov`), `webvtt` (`webm`); containers without standard embedded
    text subtitle tracks (`avi`, `ts`, `flv`) omit subtitle muxing cleanly. If stream-copy fails on
    strict containers (`webm`, `avi`, `flv`, `mp4`), the companion automatically retries with a
    container-compatible transcode fallback.
  - Track metadata: sets `language` and `title` on video (`s:v:0`), audio (`s:a:<k>`), and subtitle
    (`s:s:<m>`) streams.
  - Faststart: adds `-movflags +faststart` for `.mp4` and `.mov` outputs.
  - Atomic output: muxes to `<dest>.part.<ext>` inside the output directory and atomically renames to
    `<dest>.<ext>` (appending ` (2)`, ` (3)` if a file already exists unless `overwrite: true`).

## 7. Multi-segment and multi-host download engine

Implemented in `companion/streamcatch.py` (Python 3.9+ standard library only):

- **Concurrent job scheduler:** runs up to `maxConcurrentJobs` jobs simultaneously (default `3`, range
  `1..8`), adjustable live via `POST /settings`. Additional jobs stay `queued` until a slot opens.
- **Three-level live concurrency (global, per-hoster, per-file) & adaptive `auto` mode:**
  - Concurrency can be set to `"auto"` or an integer (`1..128`) globally (`maxConnectionsPerJob`,
    `maxConnectionsPerHost`), per hoster (`hostLimits[host]`), and per active job
    (`POST /jobs/<id>/connections`). Adjustments take effect **live** on running downloads via a
    dynamic permit gate without restarting transfers.
  - **Hoster limit detection:** if a host rejects parallel requests (`HTTP 429`, `503`, `509`, or
    concurrent connection resets while > 1 request is active) or does not support HTTP byte ranges,
    the engine immediately scales effective concurrency down to the host's tolerated cap, records
    `autoAdjusted: true` and `adjustReason` on the job and hoster cap, and finishes the download cleanly.
  - **Bandwidth saturation detection:** in `"auto"` mode or when stepping up toward high requested
    caps (e.g. `100`), the controller probes throughput across concurrency steps and caps effective
    concurrency at the saturation point when extra workers stop increasing bandwidth, setting
    `autoAdjusted: true` and reporting the measured plateau in `adjustReason`.
- **Configurable User-Agent spoofing:** the extension supports cloning the active browser's
  `User-Agent` (`browser`, default), forwarding only the captured `webRequest` header (`request`),
  using the companion's own identifier (`companion`), or a user-supplied string (`custom`).
- **Progressive HTTP(S) ranged downloads:**
  - Probes `HEAD` (or `Range: bytes=0-0` `GET` fallback) for `Content-Length` and `Accept-Ranges: bytes`.
  - When ranged requests are supported and size ≥ `minSplitSizeBytes` (default `1 MiB`), splits the
    file into `maxConnectionsPerJob` contiguous byte ranges and downloads each slice concurrently into
    `<staging>/chunk_<n>.part`, retrying transient HTTP 5xx/429/socket errors with exponential
    backoff (up to `maxRetries`, default `3`), then concatenates in order.
  - When ranges are not supported or total size is unknown, streams directly on one connection.
- **HLS downloads:**
  - Downloads `#EXT-X-MAP` init segment (if present) and all media segments concurrently.
  - If a segment's active `#EXT-X-KEY` is `METHOD=AES-128`, caches the fetched 16-byte key per URI and
    decrypts each segment in memory via FIPS-197 AES-128-CBC (RFC 8216 §5.2 IV and PKCS#7 unpadding)
    before writing to staging.
  - Concatenates init + ordered segments per track into a staged track file for FFmpeg muxing.
- **DASH downloads:**
  - Downloads each selected representation's initialization segment and media segments concurrently
    and concatenates into per-track staged files (`.mp4` / `.m4s` / `.webm`) for FFmpeg muxing.
- **Live HLS / DASH recording (non-DRM only):**
  - When a selected HLS media playlist has `isLive: true` (no `#EXT-X-ENDLIST`) or a DASH MPD has
    `type="dynamic"`, the job enters state `recording`.
  - The companion polls the playlist every `max(1.0, targetDuration / 2)` seconds (or DASH
    `minimumUpdatePeriod`), tracks already-seen media sequence numbers / segment URLs so no segment
    is duplicated, decrypts standard RFC 8216 `AES-128` clear-key segments when present, and appends
    new segments in order to the staged track file.
  - Every refresh re-checks DRM markers: if a live stream introduces DRM markers, recording aborts
    immediately with `"DRM-protected streams cannot be downloaded"`.
  - Recording ends cleanly and enters `muxing` to produce the final `.mkv` or `.mp4` when:
    1. the owner triggers `POST /jobs/<id>/stop` (**Stop & Save**),
    2. the playlist emits `#EXT-X-ENDLIST` (stream finished naturally), or
    3. an optional `maxDurationSeconds` recording limit is reached.
  - `POST /jobs/<id>/cancel` discards the recording and deletes staged files without muxing.
- **Cancellation & cleanup:** cancelling a job sets its cancel event, stops pending segment tasks,
  terminates any running FFmpeg subprocess, and removes its temporary staging folder.

## 8. Companion HTTP protocol

`companion/streamcatch.py` listens on `127.0.0.1:8770` (`--port` / `STREAMCATCH_PORT` to override).

| Subcommand | Behaviour |
| --- | --- |
| `serve` | Start the loopback companion server (`--port 8770`, `--output-dir <dir>`). |
| `native-host` | WebExtension Native Messaging stdio host (`io.github.hawkynt.streamcatch`) that autostarts `serve` on demand when the browser extension connects. |
| `detect-browsers` | Print installed browsers and native-messaging manifest paths detected on the local machine. |
| `install-host` | Cross-platform installer registering the Native Messaging host manifest for Vivaldi, Chrome, Chromium, Brave, Edge and Firefox (auto-detecting installed StreamCatch extension IDs from browser profiles). |
| `probe <url>` | Inspect an HLS, DASH, progressive URL (or `yt-dlp` URL) and print JSON tracks. |
| `download` | Submit or run a download job from CLI (`--url`, `--container mkv\|mp4`, `--output`, `--connections`). |
| `status` | Query a running companion's version, FFmpeg/`yt-dlp` availability and active jobs. |

HTTP endpoints:

| Endpoint | Behaviour |
| --- | --- |
| `GET /status` | `{ ok, version, protocolVersion, pid, scriptPath, platform, ffmpeg, ffprobe, ytdlp, outputDir, settings, activeJobs }` |
| `POST /probe` | `{ url, headers?, useExtractor?, probeSample? }` → `{ ok, streamType, drm, drmReason?, title?, durationSeconds?, variants, audioTracks, subtitleTracks, mediaInfo? }` (when `probeSample: true`, fetches the first block/segment and runs `ffprobe` for exact codecs, bitrate, channels and track counts). |
| `POST /metadata/lookup` | `{ title, pageUrl?, mediaType?, season?, episode?, year?, omdbApiKey? }` → `{ ok, kind: "movie"\|"show", imdbId?, name, showname, year?, season?, episode?, episodename?, titles: { eng, ger, deu, ... }, episodeTitles: { eng, ger, deu, ... }, posterUrl? }` using public open metadata APIs (TVmaze, IMDb suggest, Wikidata, optional OMDb). |
| `GET /jobs` | `{ jobs: [...], hosts: {...} }` — all jobs newest first with live progress (`bytesDownloaded`, `totalBytes`, `segmentsDone`, `segmentsTotal`, `segmentStates`, `mediaInfo`, `requestedConnections`, `effectiveConnections`, `autoAdjusted`, `adjustReason`, `host`, `pageHost`, `hosterHost`, `faviconUrl`, `speedBps`, `speedHistory`, `etaSeconds`, `state`, `outputPath`, `error?`) plus active per-hoster concurrency states. As soon as the first block/segment is downloaded, the companion probes it with `ffprobe` and populates `mediaInfo` (`vcodec`, `acodec`, `channels`, `bitrateKbps`, `width`, `height`, `fps`, `audioStreams`, `subtitleStreams`) live. |
| `POST /jobs/<id>/connections` | Live-adjust a running or queued job's concurrency (`{ connections: "auto" \| 1..128 }`) without restarting the download. |
| `POST /jobs/<id>/metadata` | Live-edit a queued, downloading, paused, or recording job's filename, container title, video/audio/subtitle stream titles and languages before muxing starts; marks edited fields so background metadata lookups preserve manual overrides. |
| `POST /jobs/<id>/pause` | Pause a queued, probing, or downloading job immediately, aborting active sockets while preserving all completed chunks/segments on disk and recording a `0` throughput sample in `speedHistory`. |
| `POST /jobs/<id>/resume` | Resume a paused job from its preserved completed chunks/segments without re-downloading finished parts. |
| `POST /jobs` | Enqueue a download job (§6). Rejects `drm: true` streams with HTTP `400 { error: "DRM-protected streams cannot be downloaded" }`. Deduplicates against active jobs matching normalized `sourceUrl`/`video.url` or `(filename, container)` (and, when `auto: true`, against `done` jobs and non-empty existing output files) by returning `200 { job, deduplicated: true, reason }` unless `allowDuplicate: true`. Otherwise answers `201 { job, deduplicated: false }`. |
| `POST /jobs/<id>/stop` | Stop an active live recording cleanly and mux all captured segments into the final `.mkv`/`.mp4`. |
| `POST /jobs/<id>/cancel` | Cancel a queued or running job and discard partial data. |
| `DELETE /jobs/<id>` | Remove a finished/failed/cancelled job from the list. |
| `POST /settings` | Update companion runtime defaults (`outputDir`, `maxConcurrentJobs`, `maxConnectionsPerJob`, `maxConnectionsPerHost`, `hostLimits`) live. |

**Security:**
- Every request must carry `X-StreamCatch: 1`.
- Any request carrying an `Origin` header must come from `chrome-extension://` or `moz-extension://`.
- The companion never answers CORS preflight (`OPTIONS` returns `403`), so no web page can probe or
  enqueue downloads.
- Output filenames are resolved inside `outputDir` with strict path-traversal rejection (`..` or
  directory separators in `filename` are stripped/rejected).

## 9. User interface

- **Toolbar popup (`src/ui/popup.html`):**
  - Toolbar badge shows count of accepted non-DRM streams on the active tab (excluding streams
    already queued, downloading, or finished; cancelled streams return to the list and count).
    When auto-download queues a stream, the toolbar badge briefly flashes green (`↓`) and a
    non-intrusive Shadow-DOM toast displays the queued filename on the page.
  - Lists detected streams for the active tab (title, type badge `HLS`/`DASH`/`MP4`/`YT`, resolution,
    duration, audio/subtitle counts, `DRM (unsupported)` badge when DRM-marked).
  - Quick actions per stream: **Download MKV**, **Download MP4**, **Select tracks…** (opens full
    manager pre-focused on that stream), **Hide domain / filter**.
  - Toggle **Show filtered (N)** to inspect suppressed items and why each was filtered.
  - Companion connection indicator (green up-to-date, amber offline or outdated when companion
    `version` / `protocolVersion` is older than expected) with copyable `sh`, `pwsh`, and `cmd`
    commands to start/restart the companion or install missing optional/required components (`ffmpeg`, `yt-dlp`).
- **Track picker & download manager (`src/ui/manager.html`):**
  - Full-width view with three tabs: **Track Picker** (radio for video variant with flag + 3-letter
    ISO 639-2 language dropdown, checkboxes for multiple audio tracks and multiple subtitle tracks
    each with flag + ISO 639-2 language dropdowns, editable filename, container picker
    `MKV`/`MP4`/`WebM`/`MOV`/`AVI`/`TS`/`FLV`, thumbnail source `None`/`Website`/`Generate frame`,
    metadata cleaning & default title/source URL embedding, and connection count), **All Open Tabs**
    (overview of all open browser tabs with detected streams and one-click batch queueing for
    selected tabs), and **Downloads** (live dashboard with KPI tiles, aggregate throughput area
    chart, queue status & top-hoster breakdown with hoster favicons, plus per-entry speed-history
    sparklines, multi-segment progress bars, live metadata editor, **Pause** / **Resume**,
    **Stop & Save**, **Abort**, and **Clear finished**).
- **Per-domain & global filters editor (`src/ui/filters.html`):**
  - Tabbed layout (**Per-Domain Rules** | **Global Defaults** | **Template Builder & Defaults** | **Backup & Import**).
  - Selectable per-domain rules grid where clicking any row loads it into the rule editor below,
    supporting shared multi-domain rules and visual chip pickers (domains/wildcards, codecs,
    preferred resolutions, and audio/subtitle languages), search filtering, inline **Clone to
    domain…** workflow, audio stream count rule picker (`inherit`, `any`, `none (0)`, `exact N`,
    `at least N`, `at most N`, `between min–max`), rename-safe saving, and live filename template
    preview.
  - **Settings Backup & Import (`streamcatch.settings.v1`):** export all settings, global/per-domain
    filter rules, custom user template presets, and companion concurrency/hoster limits to a portable
    JSON file (or clipboard), and import from file or pasted JSON in **Merge** (non-destructive) or
    **Replace** mode with pre-import validation and item-count preview.
  - Outside the extension (plain HTTP / `file://`), all UI pages render deterministic demo data for
    `tools/screenshots.sh`.

## 10. Packaging

- Single source tree (`extension/`); `tools/build.mjs` emits `dist/chromium/` and `dist/firefox/`
  with target-specific Manifest V3 `manifest.json`:
  - Chromium (`minimum_chrome_version: "116"`): `background.service_worker`, `permissions: ["webRequest", "tabs", "scripting", "storage", "downloads", "alarms", "nativeMessaging"]`, `host_permissions: ["<all_urls>"]`, and `"sandbox": { "pages": ["src/ui/plugin-sandbox.html"] }` with sandbox CSP `"sandbox allow-scripts; script-src 'self' 'unsafe-eval'"` for isolated user plugin execution.
  - Firefox (`strict_min_version: "128.0"`): `background.scripts`, `browser_specific_settings.gecko`
    with `id: "streamcatch@hawkynt.github.io"` and `data_collection_permissions: { required: ["none"] }`.
- **Direct browser fallback:** When the companion is offline and cannot be autostarted, progressive
  single-file streams (`progressive`, `audio`, `subtitle`) can still be downloaded directly through
  the browser's own `downloads` API; HLS/DASH muxing and live recording require the companion.
- Artifacts: `streamcatch-chromium-<v>.crx`, `streamcatch-chromium-<v>.zip`,
  `streamcatch-firefox-<v>.xpi`, `streamcatch-companion-<v>.py`.
- `package.json` version `X.Y.Z+N` (stamped by CI) maps to extension version `X.Y.Z.N`.

## 11. Sources

- **CRX3 container** (`tools/crx3.mjs`): Chromium `components/crx_file/crx3.proto` and `crx_verifier.cc`
  (BSD-3-Clause; rung 1), matching Hawkynt's `AiShellExtension` packer (LGPL-3.0-or-later).
- **ZIP writer** (`tools/zip.mjs`): PKWARE APPNOTE.TXT 6.3.x (reference material; rung 3), CRC-32
  polynomial `0xEDB88320`.
- **HLS playlist syntax & AES-128 IV / PKCS#7 rules**: IETF RFC 8216 — HTTP Live Streaming (reference
  material; rung 3).
- **MPEG-DASH MPD schema & SegmentTemplate expansion**: ISO/IEC 23009-1 (reference material; rung 3).
- **AES-128-CBC block cipher**: NIST FIPS 197 (AES) & NIST SP 800-38A (CBC mode) (reference material;
  rung 3), verified in tests against OpenSSL (`openssl enc -aes-128-cbc`) and NIST FIPS-197 Appendix B
  test vectors.
- **DASH / HLS DRM System IDs**: DASH-IF Content Protection System IDs registry (reference material;
  rung 3) — used strictly for detection and refusal of DRM-protected streams.
- **HTTP Byte-Range requests**: IETF RFC 9110 §14 (reference material; rung 3).
- **Muxing & container metadata**: FFmpeg documentation (`ffmpeg`, `ffprobe`, LGPL/GPL external tool
  invoked as a subprocess by the user).
- **SerienStream series scraping & host-link resolution** (`src/domain/serienstream.js`):
  `~/Projects/SSDOwnloader` — same author, LGPL-3.0-or-later (rung 1, licence-compatible source).
  The `episode-row` selectors, the `/r?t=` bridge, the VOE player-config decoding chain (ROT13 → pair
  stripping → base64 → charCode−3 → reverse → base64 → JSON) and the `pass_md5` media-base +
  random-suffix token scheme were ported from its scraper and verified against live `serienstream.to` /
  voe.sx / brittanytotalunder.com / playmogo.com responses.
- **Anime-Loads download protocol** (`src/domain/animeloads.js`): live-captured reference material
  (rung 3), verified against live responses as the oracle. Observed in a real browser and copied
  exactly: the DDoS-Guard v1 handshake (`check.js` id → `/.well-known/ddos-guard/id/<id>` →
  `check.ddos-guard.net/set/id/<id>` → retry), the image-captcha oracle (`POST /files/captcha` with
  `rT:1` returns five icon hashes; `rT:2` with `pC=<hash>` answers `'1'` for the correct icon;
  `POST /ajax/captcha` with the winning hash returns `{ code: "success", content, reflink }`), the
  `GET /leave/<token>?rnd=<n>` redirect, and the `data-enc` row tuple with the group/flag selectors.

## 12. User site plugin system & batch catalog selection

StreamCatch ships no user-editable site-specific scrapers by default. Instead, users can
author or import their own site-specific JavaScript provider plugins (`.js`) that return structured
catalog metadata (shows, movies, seasons, episodes, hosters, resolutions, and languages), feeding
into StreamCatch's standard selection UI, filter rules, metadata lookup, and download pipeline.
A small set of built-in providers (§12.2, §12.3) implements the same contract in pure domain code.

### 12.1 Plugin module contract

Each user plugin is a JavaScript file exporting a provider object (`export default { ... }`,
`module.exports = { ... }`, or returning a plain object):

- `id` (string, required): unique slug (auto-derived from `name` if omitted).
- `name` (string, required): display name shown in the Plugins Manager and Catalog picker.
- `version` (string, optional): semantic version (default `"1.0.0"`).
- `description` (string, optional): short summary.
- `matches` (string[], required): URL match patterns (e.g. `"*://*.example.org/*"`, `"*.example.org"`,
  or `/regex/`).
- `async discover(ctx)` (required): receives `{ url, html, title, parseHtml(str), resolveUrl(rel, base), fetchText(url, opts), fetchJson(url, opts), log(msg) }` and returns a catalog object:
  - `kind`: `"series" | "movie" | "playlist"`
  - `title`, `year?`, `posterUrl?`
  - `seasons`: `[{ season, title?, episodes: [{ id, season?, episode?, title, url?, year?, durationSeconds?, languages?: string[], resolutions?: string[], hosters?: [{ id?, name, url?, host?, faviconUrl?, streamType?, language?, resolution?, headers? }] }] }]`
    (flat `episodes` or `items` arrays are also accepted and normalized into a single group).
- `async resolve(episode, selection, ctx)` (optional): given the selected `episode` and user choice
  `{ hoster, language, resolution, filename }`, returns `{ streamUrl, streamType?, headers?, audioTracks?, subtitleTracks?, filename?, pageUrl? }`. When omitted, StreamCatch uses the selected
  hoster's `url` (or `episode.url`).

### 12.1.1 Per-service ordered preference rules & hoster favicons

Each catalog service (keyed by plugin `id`, stored under `settings.catalogPreferences[pluginId]`
and included in `streamcatch.settings.v1` backups) supports deterministic, ordered source selection:

- **Criterion priority order (`priorityOrder`):** an ordered permutation of `["language", "resolution", "hoster"]`. When an episode lacks the ideal combination (e.g. only `(Hoster B, 1080p)` and `(Hoster A, 720p)` exist), `priorityOrder` decides which fallback wins (`resolution` before `hoster` picks `Hoster B 1080p`; `hoster` before `resolution` picks `Hoster A 720p`).
- **Ordered value lists:** `preferredLanguages` (ISO 639-2 with flags), `preferredResolutions` (`2160p`, `1080p`, `720p`, `480p`), and `preferredHosters`.
- **Explicit ordered fallback combo rules (`comboRules`):** optional list of `{ language?, resolution?, hoster? }` rules evaluated strictly top-to-bottom before falling back to `priorityOrder`.
- **Smart preselection & indicators:** the Catalog UI renders each hoster's favicon alongside its source dropdown, marks fallback episodes with an explanatory `FALLBACK` pill, and provides one-click **Select visible (with fallbacks)** and **Select exact matches only** actions.

### 12.2 Isolation & execution model

- **Built-in Schema.org JSON-LD provider (`builtin-jsonld`):** pure ES-module parser (zero `eval`,
  runs in both Chromium and Firefox) extracting standard `TVSeries`, `TVSeason`, `TVEpisode`,
  `Movie`, `VideoObject`, and `ItemList` JSON-LD blocks on any webpage.
- **User JS plugins:** executed inside a null-origin sandboxed iframe (`src/ui/plugin-sandbox.html`,
  declared via MV3 `"sandbox"` in Chromium) with zero access to browser extension APIs, extension
  storage, or cookies. Network helper calls (`ctx.fetchText`, `ctx.fetchJson`) pass over structured
  `postMessage` RPC to the background service worker, which restricts fetches strictly to `http:`
  and `https:` URLs.
- **Pipeline handoff:** resolved stream URLs enter the existing companion probe, DRM check, domain
  filter, track preference, metadata lookup, template naming, deduplication, and temp-first
  multi-segment download pipeline. Items resolving to a `pageUrl` open in a tab for StreamCatch's
  passive stream detector.
- **Storage & backup:** user plugins are stored in `storage.local` under `settings.userPlugins` and
  are included in portable `streamcatch.settings.v1` Backup & Import payloads.

### 12.3 Built-in site providers

Two site-specific providers ship as pure domain modules (no user code, no sandbox) and implement the
§12.1 contract through the same catalog picker, preference rules and queue pipeline as user plugins.
All built-ins share the single master enable setting (`enableBuiltinJsonLd`, kept for backup
compatibility) and are listed in the Plugins manager; site built-ins are scanned from the manager's
Catalog view — the popup's series panel stays user-plugin-only. Anime-Loads series pages exceed the
previous 4 MB limits: the tab-document and `pluginFetch` response caps are 32 MB.

- **`builtin-serienstream`** (`*://*.serienstream.to/*`, `src/domain/serienstream.js`): `discover`
  scrapes the series/season page (every `#season-nav` staffel link, `tr.episode-row` deduplicated by
  `(season, episode)`). `resolve` fetches the episode page, ranks the `button.link-box` host links by
  the selected language and walks the `/r?t=` bridge into the VOE player config (`source`,
  `fallback[].file`, `direct_access_url`) or the Doodstream `pass_md5` bridge (media base plus
  `?token=<token>&expiry=<ms>`), falling through to the next candidate host when one fails.
- **`builtin-animeloads`** (`*://*.anime-loads.org/*`, `src/domain/animeloads.js`): `discover` merges
  the page's download groups into one hoster choice per episode row (tagged with language, resolution
  and the row encoding). `resolve` first clears the DDoS-Guard v1 challenge without JavaScript
  (`403` → `check.js` id → `/.well-known/ddos-guard/id/<id>` → `set/id/<id>` → retry), then solves the
  row's image captcha with the five-hash oracle (`rT:1` → probe each hash with `rT:2` →
  `ajax/captcha` with the winning hash) and follows `leave/<token>` to a direct media URL. A host
  page that resolves no further is returned as a `pageUrl` and handed to the passive stream detector.
