# Contributing

Read [`AGENTS.md`](AGENTS.md) first: it is the working agreement for every contributor.

## Prerequisites

- Node.js 22 or newer (tests, build — no npm dependencies)
- Python 3.9 or newer (the companion and its tests — standard library only)
- FFmpeg (`ffmpeg` and `ffprobe` on `PATH`) for muxing tests and local downloads
- Optional: `yt-dlp` on `PATH` for non-DRM site extractor fallback, 7-Zip (ZIP verification test),
  OpenSSL (AES-128 oracle test), Firefox (`tools/screenshots.sh`)

## Build

```bash
node tools/build.mjs                       # throwaway CRX key, new extension id every build
node tools/build.mjs --key path/to/key.pem # stable id
```

Output in `dist/`: `chromium/` and `firefox/` (unpacked, for *Load unpacked* / *Load Temporary
Add-on*), `streamcatch-chromium-<v>.crx`, `streamcatch-chromium-<v>.zip`,
`streamcatch-firefox-<v>.xpi`, `streamcatch-companion-<v>.py`.

## Test

```bash
npm test
```

runs `node --test "tests/*.test.mjs"` (extension domain, HLS/DASH parsing, filters, naming, ZIP,
CRX3, manifests) and `python3 -m unittest discover -s tests -v` (companion API, multi-segment and
multi-host downloads, RFC 8216 AES-128 decryption against OpenSSL, FFmpeg MKV/MP4 multi-track muxing
verified with `ffprobe`, DRM refusal, optional extractor integration).

## Commit conventions

Subjects (and every line of a pull request title and description) start with a prefix: `+` added ·
`-` removed · `*` changed · `#` bug fixed · `!` critical to-do. No prose paragraphs. Commits are
signed.

## Continuous integration

| Workflow | Trigger | Purpose |
|---|---|---|
| `smoke.yml` | push to a working branch; a pull request from a fork | Tests, a full build, README check. The ticket to board the train. |
| `ci.yml` | dispatched by the train on `merge-train`; called by `release.yml` | Tests on Linux, Windows and macOS, `web-ext lint` on the Firefox build, README check. |
| `train.yml` | a finished Smoke or CI run, a `/merge` comment, every 30 minutes | The merge train: batches eligible pull requests, runs `ci.yml` once, merges. |
| `_build.yml` | called by release/nightly | Stamps the version, builds CRX/ZIP/XPI/companion, signs the XPI when AMO credentials exist. |
| `nightly.yml` | after the train merges into `main` | Dated `nightly-YYYYMMDD` prerelease, GFS-pruned. |
| `release.yml` | manual dispatch | Dated `vYYYYMMDD` release. |

`main` takes changes only from the merge train. The train, its boarding rules, the ruleset and the
shared actions are specified once in
[`Hawkynt/RepositoryTemplate`](https://github.com/Hawkynt/RepositoryTemplate) (`merge-train/`).

Repository secrets used by `_build.yml`, all optional:

| Secret | Effect |
|---|---|
| `CRX_PRIVATE_KEY` | PEM of the CRX signing key: the Chromium extension id stays the same across builds. |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | addons.mozilla.org API credentials: the XPI is signed (unlisted) and installs in release Firefox. |

### When the repo-README check fails

```bash
curl -sL https://raw.githubusercontent.com/Hawkynt/RepositoryTemplate/v1/scripts/repo-readme.mjs -o repo-readme.mjs
node repo-readme.mjs --check . --repo Hawkynt/StreamCatch
```

## Releases

Stable releases are cut manually by the maintainer (`gh workflow run release.yml`). Never cut one
unless explicitly asked.
