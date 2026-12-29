import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOpaqueStreamId,
  cleanTabTitle,
  cleanReleaseClutter,
  parseEpisodeInfo,
  normalizeVideoCodec,
  normalizeChannels,
  sanitizeFilename,
  selectFilenameContext,
  deriveFilename,
} from '../extension/src/domain/naming.js';

test('isOpaqueStreamId recognizes generic manifest names, UUIDs, numeric IDs and hex hashes', () => {
  assert.equal(isOpaqueStreamId('index'), true);
  assert.equal(isOpaqueStreamId('master'), true);
  assert.equal(isOpaqueStreamId('playlist'), true);
  assert.equal(isOpaqueStreamId('videoplayback'), true);
  assert.equal(isOpaqueStreamId('chunklist_b2500000'), true);
  assert.equal(isOpaqueStreamId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isOpaqueStreamId('938471293847'), true);
  assert.equal(isOpaqueStreamId('a9f4c28e11b0d7e39c21'), true);
  assert.equal(isOpaqueStreamId('seg_00042'), true);

  assert.equal(isOpaqueStreamId('Big Buck Bunny 1080p'), false);
  assert.equal(isOpaqueStreamId('Episode 04 - The Summit'), false);
});

test('cleanTabTitle removes notification counts and trailing site suffixes', () => {
  assert.equal(cleanTabTitle('(2) Building a Compiler in Rust - YouTube', 'www.youtube.com'), 'Building a Compiler in Rust');
  assert.equal(cleanTabTitle('Mountain Timelapse | Vimeo', 'vimeo.com'), 'Mountain Timelapse');
  assert.equal(cleanTabTitle('Lecture 7 — Example University', 'example.edu'), 'Lecture 7');
  assert.equal(cleanTabTitle('Part 1 - Introduction', 'unknown.org'), 'Part 1 - Introduction');
});

test('sanitizeFilename handles illegal characters, trailing dots and Windows reserved device names', () => {
  assert.equal(sanitizeFilename('A/B: C*D?"E<F>G|H'), 'A-B- C-D-E-F-G-H');
  assert.equal(sanitizeFilename('  ...hello world...  '), 'hello world');
  assert.equal(sanitizeFilename('CON'), 'CON_');
  assert.equal(sanitizeFilename('lpt1'), 'lpt1_');
  assert.equal(sanitizeFilename('nul'), 'nul_');
  assert.ok(sanitizeFilename('x'.repeat(250)).length <= 180);
});

test('deriveFilename prefers page metadata and tab title over opaque stream IDs', () => {
  const fromMeta = deriveFilename({
    pageMeta: { ogTitle: 'Alpine Documentary: Winter' },
    tabTitle: 'Alpine Documentary - ExampleTV',
    url: 'https://cdn.example/a9f4c28e11b0d7e3/master.m3u8',
    domain: 'exampletv.org',
    resolution: '1080p',
    template: '{title} [{resolution}]',
  });
  assert.equal(fromMeta, 'Alpine Documentary- Winter [1080p]');

  const fromTab = deriveFilename({
    tabTitle: 'Rust Async Deep Dive - YouTube',
    url: 'https://rr1---sn.googlevideo.com/videoplayback?id=12345',
    domain: 'www.youtube.com',
    template: '{title}',
  });
  assert.equal(fromTab, 'Rust Async Deep Dive');

  const fallback = deriveFilename({
    tabTitle: '',
    url: 'https://cdn.example/index.m3u8',
    domain: 'cdn.example',
    now: new Date('2026-12-28T20:15:00Z'),
  });
  assert.equal(fallback, 'cdn.example-2026-12-28-2015');
});

test('cleanReleaseClutter strips release groups, format/codec tags and dot separators', () => {
  assert.equal(
    cleanReleaseClutter('[SubTeam] Example.Show.S04E01.1080p.WEB-DL.x265.DDP5.1-GROUP'),
    'Example Show S04E01',
  );
  assert.equal(
    cleanReleaseClutter('Alpine_Documentary_2160p_BluRay_10bit_HEVC_AAC-RLS'),
    'Alpine Documentary',
  );
  assert.equal(
    cleanReleaseClutter('Watch Dexter.S05E01.Auf.Wiedersehen.Rita.Bennett.GERMAN.AC3D.720p.BluRay.x264-GRP'),
    'Dexter S05E01 Auf Wiedersehen Rita Bennett',
  );
});

test('parseEpisodeInfo extracts show, season and episode from standard title and URL patterns', () => {
  assert.deepEqual(parseEpisodeInfo('Example Show S04E01 - Pilot', ''), {
    show: 'Example Show',
    season: 4,
    episode: 1,
  });
  assert.deepEqual(parseEpisodeInfo('Example Show - 4x02', ''), {
    show: 'Example Show',
    season: 4,
    episode: 2,
  });
  assert.deepEqual(
    parseEpisodeInfo('Pilot Episode', 'https://videos.example/series/example-show/staffel-4/episode-1'),
    { show: 'Example Show', season: 4, episode: 1 },
  );
});

test('deriveFilename supports zero-padded episode templates, codec/channel tokens and trailing {ext}', () => {
  assert.equal(normalizeVideoCodec('avc1.64002a'), 'h264');
  assert.equal(normalizeVideoCodec('hvc1.1.6.L120'), 'hevc');
  assert.equal(normalizeVideoCodec('av01.0.12M.08'), 'av1');
  assert.equal(normalizeChannels('6'), '5.1');
  assert.equal(normalizeChannels('2'), '2.0');

  const name = deriveFilename({
    tabTitle: '[Grp] Example.Show.S04E01.1080p.WEB-DL.x264-TEAM',
    domain: 'videos.example',
    vcodec: 'avc1.64002a',
    channels: '6',
    container: 'mkv',
    template: '{show} - {season}x{episode:00} ({vcodec}).{channels}.{ext}',
  });
  assert.equal(name, 'Example Show - 4x01 (h264).5.1');
});

test('selectFilenameContext preserves originating page title/URL when tab navigates before probe completes', () => {
  const snapshot = {
    tabTitle: 'Example Show S04E01 - Watch',
    pageUrl: 'https://videos.example/series/example-show/season-4/episode-1',
    domain: 'videos.example',
    pageMeta: { ogTitle: 'Example Show S04E01' },
  };
  const nextPage = {
    tabTitle: 'Example Show S04E02 - Watch',
    pageUrl: 'https://videos.example/series/example-show/season-4/episode-2',
    domain: 'videos.example',
    pageMeta: { ogTitle: 'Example Show S04E02' },
  };
  // Tab navigated to Episode 2 -> must keep Episode 1 snapshot, NOT Episode 2!
  const chosen = selectFilenameContext(snapshot, nextPage);
  assert.equal(chosen.tabTitle, snapshot.tabTitle);
  assert.equal(chosen.pageUrl, snapshot.pageUrl);
  assert.deepEqual(chosen.pageMeta, snapshot.pageMeta);

  // If still on same page and live title/metadata hydrated later, enrich snapshot safely
  const samePageEnriched = selectFilenameContext(
    { tabTitle: '', pageUrl: snapshot.pageUrl, domain: 'videos.example', pageMeta: null },
    { tabTitle: 'Example Show S04E01 - Watch', pageUrl: snapshot.pageUrl, domain: 'videos.example', pageMeta: { ogTitle: 'Example Show S04E01 HD' } },
  );
  assert.equal(samePageEnriched.tabTitle, 'Example Show S04E01 - Watch');
  assert.equal(samePageEnriched.pageMeta.ogTitle, 'Example Show S04E01 HD');

  // Empty/missing snapshot falls back cleanly to live context
  const fallbackLive = selectFilenameContext(null, nextPage);
  assert.equal(fallbackLive.tabTitle, nextPage.tabTitle);
  assert.equal(fallbackLive.pageUrl, nextPage.pageUrl);
});
