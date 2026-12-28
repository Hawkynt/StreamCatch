import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  evaluateFilter,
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
