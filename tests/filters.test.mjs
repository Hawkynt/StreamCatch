import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  evaluateFilter,
  deriveSimilarDomainRule,
  shouldAutoDownload,
  findDuplicateJob,
} from '../extension/src/domain/filters.js';

test('resolveEffectiveFilter prioritizes exact host over specific wildcard over parent wildcard over global', () => {
  const config = {
    global: { ...DEFAULT_GLOBAL_FILTER, minSizeBytes: 500_000, minDurationSeconds: 15 },
    domains: {
      '*.example.com': { minDurationSeconds: 30 },
      '*.video.example.com': { minSizeBytes: 1_000_000 },
      'hd.video.example.com': { minDurationSeconds: 5 },
    },
  };
  const exact = resolveEffectiveFilter('hd.video.example.com', config);
  assert.equal(exact.minDurationSeconds, 5);
  assert.equal(exact.minSizeBytes, 500_000);

  const subWild = resolveEffectiveFilter('cdn1.video.example.com', config);
  assert.equal(subWild.minSizeBytes, 1_000_000);
  assert.equal(subWild.minDurationSeconds, 15);

  const rootWild = resolveEffectiveFilter('blog.example.com', config);
  assert.equal(rootWild.minDurationSeconds, 30);
});

test('evaluateFilter rejects small progressive files, short clips, ad URLs, blocked types, and muted domains', () => {
  const rule = { ...DEFAULT_GLOBAL_FILTER };

  // Small progressive MP4 rejected
  const small = evaluateFilter(
    { url: 'https://site.example/preview.mp4', streamType: 'progressive', sizeBytes: 50_000 },
    rule,
    { hasManifest: false },
  );
  assert.equal(small.accepted, false);
  assert.match(small.reason, /minimum size/i);

  // Small HLS manifest is EXEMPT from byte size check (a 3 KiB playlist points to a full video)
  const manifest = evaluateFilter(
    { url: 'https://site.example/master.m3u8', streamType: 'hls', sizeBytes: 3_000, durationSeconds: 120 },
    rule,
    { hasManifest: true },
  );
  assert.equal(manifest.accepted, true);

  // Short video rejected
  const shortClip = evaluateFilter(
    { url: 'https://site.example/bumper.m3u8', streamType: 'hls', durationSeconds: 4 },
    rule,
    { hasManifest: true },
  );
  assert.equal(shortClip.accepted, false);
  assert.match(shortClip.reason, /minimum duration/i);

  // Ad URL rejected
  const ad = evaluateFilter(
    { url: 'https://ads.doubleclick.net/video/preroll.mp4', streamType: 'progressive', sizeBytes: 5_000_000 },
    rule,
    { hasManifest: false },
  );
  assert.equal(ad.accepted, false);
  assert.match(ad.reason, /blocked pattern/i);

  // Raw segment suppressed when manifest is present
  const seg = evaluateFilter(
    { url: 'https://cdn.example/seg_001.ts', streamType: 'segment', sizeBytes: 2_000_000 },
    { ...rule, allowedTypes: [...rule.allowedTypes, 'segment'] },
    { hasManifest: true },
  );
  assert.equal(seg.accepted, false);
  assert.match(seg.reason, /manifest/i);

  // Muted domain rejects everything
  const muted = evaluateFilter(
    { url: 'https://site.example/video.mp4', streamType: 'progressive', sizeBytes: 50_000_000 },
    { ...rule, enabled: false },
    { hasManifest: false },
  );
  assert.equal(muted.accepted, false);
  assert.match(muted.reason, /muted/i);
});

test('evaluateFilter keeps DRM streams visible by default so user sees why they are unsupported, hides when hideDrm=true', () => {
  const drmCandidate = { url: 'https://site.example/drm.mpd', streamType: 'dash', drm: true, drmReason: 'Widevine' };
  assert.equal(evaluateFilter(drmCandidate, { ...DEFAULT_GLOBAL_FILTER, hideDrm: false }, {}).accepted, true);
  const hidden = evaluateFilter(drmCandidate, { ...DEFAULT_GLOBAL_FILTER, hideDrm: true }, {});
  assert.equal(hidden.accepted, false);
  assert.match(hidden.reason, /DRM/i);
});

test('evaluateFilter does not block disguised extensions when stream was confirmed by MIME/signature', () => {
  const disguisedHls = {
    url: 'https://cdn.example/thumbs/poster.png?t=1',
    streamType: 'hls',
    extension: 'png',
    confirmedByHeader: true,
  };
  assert.equal(evaluateFilter(disguisedHls, DEFAULT_GLOBAL_FILTER, {}).accepted, true);

  // Unconfirmed .png is still rejected
  const realPng = {
    url: 'https://cdn.example/thumbs/poster.png',
    streamType: 'progressive',
    extension: 'png',
    confirmedByHeader: false,
  };
  assert.equal(evaluateFilter(realPng, DEFAULT_GLOBAL_FILTER, {}).accepted, false);
});

test('evaluateFilter enforces compound rules like only HLS video with at least one audio stream', () => {
  const hlsWithAudioRule = {
    ...DEFAULT_GLOBAL_FILTER,
    allowedTypes: ['hls'],
    requireVideo: true,
    requireAudio: true,
  };

  // HLS video with separate audio track -> accepted
  assert.equal(
    evaluateFilter(
      {
        url: 'https://cdn.example/master.m3u8',
        streamType: 'hls',
        variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a' }],
        audioTracks: [{ language: 'deu', url: 'https://cdn.example/de.m3u8' }],
      },
      hlsWithAudioRule,
      {},
    ).accepted,
    true,
  );

  // HLS video with muxed audio codec -> accepted
  assert.equal(
    evaluateFilter(
      {
        url: 'https://cdn.example/muxed.m3u8',
        streamType: 'hls',
        variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a,mp4a.40.2' }],
        audioTracks: [],
      },
      hlsWithAudioRule,
      {},
    ).accepted,
    true,
  );

  // Video-only HLS (no separate audio, no audio codec, hasAudio=false) -> rejected
  const mutedHls = evaluateFilter(
    {
      url: 'https://cdn.example/video-only.m3u8',
      streamType: 'hls',
      variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a', hasAudio: false }],
      audioTracks: [],
    },
    hlsWithAudioRule,
    {},
  );
  assert.equal(mutedHls.accepted, false);
  assert.match(mutedHls.reason, /audio/i);

  // Audio-only stream -> rejected by requireVideo / allowedTypes
  const audioOnly = evaluateFilter(
    { url: 'https://cdn.example/a.m4a', streamType: 'audio', sizeBytes: 5_000_000 },
    { ...DEFAULT_GLOBAL_FILTER, requireVideo: true },
    {},
  );
  assert.equal(audioOnly.accepted, false);
  assert.match(audioOnly.reason, /video/i);
});

test('deriveSimilarDomainRule derives editable domain filter rules from a selected stream', () => {
  const hlsWithAudio = deriveSimilarDomainRule({
    streamType: 'hls',
    durationSeconds: 1800,
    variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a' }],
    audioTracks: [{ language: 'deu', url: 'https://cdn.example/de.m3u8' }],
  });
  assert.equal(hlsWithAudio.enabled, true);
  assert.deepEqual(hlsWithAudio.allowedTypes, ['hls']);
  assert.equal(hlsWithAudio.requireVideo, true);
  assert.equal(hlsWithAudio.requireAudio, true);
  assert.ok(hlsWithAudio.minDurationSeconds >= 60);

  const progMp4 = deriveSimilarDomainRule({
    streamType: 'progressive',
    sizeBytes: 120_000_000,
    durationSeconds: 600,
  });
  assert.deepEqual(progMp4.allowedTypes, ['progressive']);
  assert.equal(progMp4.requireVideo, true);
  assert.ok(progMp4.minSizeBytes >= 1_048_576);

  const audioOnly = deriveSimilarDomainRule({
    streamType: 'audio',
    sizeBytes: 4_000_000,
  });
  assert.deepEqual(audioOnly.allowedTypes, ['audio']);
  assert.equal(audioOnly.requireVideo, false);
  assert.equal(audioOnly.requireAudio, true);
});

test('resolveEffectiveFilter matches www. and bare host equivalently while preferring exact match', () => {
  const cfg = {
    global: DEFAULT_GLOBAL_FILTER,
    domains: {
      'example.org': { allowedTypes: ['hls'], requireAudio: true },
    },
  };
  const onWww = resolveEffectiveFilter('www.example.org', cfg);
  assert.deepEqual(onWww.allowedTypes, ['hls']);
  assert.equal(onWww.requireAudio, true);
  assert.equal(onWww.matchedPattern, 'example.org');

  const cfgWww = {
    global: DEFAULT_GLOBAL_FILTER,
    domains: {
      'www.example.org': { allowedTypes: ['dash'] },
    },
  };
  const onBare = resolveEffectiveFilter('example.org', cfgWww);
  assert.deepEqual(onBare.allowedTypes, ['dash']);
  assert.equal(onBare.matchedPattern, 'www.example.org');
});

test('evaluateFilter enforces allowedUrlPatterns and hides child media playlists covered by a master playlist', () => {
  const allowRule = {
    ...DEFAULT_GLOBAL_FILTER,
    allowedUrlPatterns: ['/master\\.m3u8', 'cdn-main\\.example'],
  };
  assert.equal(
    evaluateFilter({ url: 'https://cdn-main.example/video/index.m3u8', streamType: 'hls' }, allowRule, {}).accepted,
    true,
  );
  const rejected = evaluateFilter({ url: 'https://other-cdn.example/teaser.m3u8', streamType: 'hls' }, allowRule, {});
  assert.equal(rejected.accepted, false);
  assert.match(rejected.reason, /allowed pattern/i);

  const childRes = evaluateFilter(
    { url: 'https://cdn.example/v/1080p.m3u8', streamType: 'hls' },
    DEFAULT_GLOBAL_FILTER,
    { masterChildUrls: new Set(['https://cdn.example/v/1080p.m3u8']) },
  );
  assert.equal(childRes.accepted, false);
  assert.match(childRes.reason, /master playlist/i);
});

test('evaluateFilter enforces minHeight resolution threshold', () => {
  const rule = { ...DEFAULT_GLOBAL_FILTER, minHeight: 240 };
  assert.equal(
    evaluateFilter({ url: 'https://cdn.example/a.m3u8', streamType: 'hls', variants: [{ height: 144 }] }, rule, {}).accepted,
    false,
  );
  assert.equal(
    evaluateFilter({ url: 'https://cdn.example/b.m3u8', streamType: 'hls', variants: [{ height: 240 }, { height: 720 }] }, rule, {}).accepted,
    true,
  );
  // Unknown height (unprobed stream) is not falsely dropped before probing
  assert.equal(
    evaluateFilter({ url: 'https://cdn.example/c.m3u8', streamType: 'hls', variants: [] }, rule, {}).accepted,
    true,
  );
});

test('shouldAutoDownload requires opt-in rule, passing filter, non-DRM, non-live and deduplication', () => {
  const autoRule = {
    ...DEFAULT_GLOBAL_FILTER,
    allowedTypes: ['hls'],
    minHeight: 240,
    requireVideo: true,
    requireAudio: true,
    autoDownload: true,
  };
  const goodStream = {
    url: 'https://cdn.example/ep1/master.m3u8',
    streamType: 'hls',
    drm: false,
    isLive: false,
    variants: [{ width: 1280, height: 720, codecs: 'avc1,mp4a' }],
    audioTracks: [{ language: 'deu', url: 'https://cdn.example/ep1/de.m3u8' }],
  };
  const seen = new Set();

  assert.equal(shouldAutoDownload(goodStream, autoRule, {}, seen).auto, true);
  // Already queued URL is skipped
  seen.add(goodStream.url);
  assert.equal(shouldAutoDownload(goodStream, autoRule, {}, seen).auto, false);
  // Off by default when autoDownload is false
  assert.equal(shouldAutoDownload(goodStream, { ...autoRule, autoDownload: false }, {}, new Set()).auto, false);
  // Refuses DRM streams
  assert.equal(shouldAutoDownload({ ...goodStream, drm: true }, autoRule, {}, new Set()).auto, false);
  // Skips infinite live streams
  assert.equal(shouldAutoDownload({ ...goodStream, isLive: true }, autoRule, {}, new Set()).auto, false);
  // Rejects streams below minHeight
  assert.equal(
    shouldAutoDownload({ ...goodStream, variants: [{ width: 256, height: 144, codecs: 'avc1,mp4a' }] }, autoRule, {}, new Set()).auto,
    false,
  );
  // Deduplicates normalized URLs (ignoring #hash) and variant URLs already queued
  const seenChild = new Set(['https://cdn.example/ep1/1080p.m3u8']);
  assert.equal(
    shouldAutoDownload(
      { ...goodStream, url: 'https://cdn.example/ep1/master.m3u8#frag', variants: [{ url: 'https://cdn.example/ep1/1080p.m3u8', height: 1080, codecs: 'avc1,mp4a' }] },
      autoRule,
      {},
      seenChild,
    ).auto,
    false,
  );
});

test('findDuplicateJob detects duplicate active/done downloads by URL or filename+container and ignores cancelled jobs', () => {
  const jobs = [
    { id: 'j1', state: 'downloading', sourceUrl: 'https://cdn.example/ep3/master.m3u8', videoUrl: 'https://cdn.example/ep3/v1.m3u8', filename: 'Example Show S04E03', container: 'mkv' },
    { id: 'j2', state: 'done', sourceUrl: 'https://cdn.example/ep2/master.m3u8', videoUrl: 'https://cdn.example/ep2/v1.m3u8', filename: 'Example Show S04E02', container: 'mkv' },
    { id: 'j3', state: 'cancelled', sourceUrl: 'https://cdn.example/ep1/master.m3u8', videoUrl: 'https://cdn.example/ep1/v1.m3u8', filename: 'Example Show S04E01', container: 'mkv' },
  ];

  // Matches active job by child videoUrl even when sourceUrl differs
  assert.equal(
    findDuplicateJob({ sourceUrl: 'https://cdn.example/ep3/v1.m3u8', filename: 'Different', container: 'mkv' }, jobs)?.id,
    'j1',
  );
  // Matches active job by case-insensitive filename + container even when signed token URL changed
  assert.equal(
    findDuplicateJob({ sourceUrl: 'https://cdn.example/ep3/master.m3u8?token=new', filename: 'example show s04e03', container: 'MKV' }, jobs)?.id,
    'j1',
  );
  // Done job is ignored unless includeDone=true (used by auto-download)
  assert.equal(
    findDuplicateJob({ sourceUrl: 'https://cdn.example/ep2/master.m3u8?token=2', filename: 'Example Show S04E02', container: 'mkv' }, jobs, { includeDone: false }),
    null,
  );
  assert.equal(
    findDuplicateJob({ sourceUrl: 'https://cdn.example/ep2/master.m3u8?token=2', filename: 'Example Show S04E02', container: 'mkv' }, jobs, { includeDone: true })?.id,
    'j2',
  );
  // Cancelled job never blocks re-download
  assert.equal(
    findDuplicateJob({ sourceUrl: 'https://cdn.example/ep1/master.m3u8', filename: 'Example Show S04E01', container: 'mkv' }, jobs, { includeDone: true }),
    null,
  );
});
