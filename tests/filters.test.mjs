import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  evaluateFilter,
  deriveSimilarDomainRule,
  shouldAutoDownload,
  findDuplicateJob,
  countCandidateAudioTracks,
  normalizeAudioConstraint,
  buildAudioConstraintFields,
  cloneDomainRule,
  filterRequiresInternalProbe,
  getRuleHostPatterns,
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

test('audio track count rules support none (0), exact (1 or 2), at least, at most, range and legacy requireAudio', () => {
  const noAudioStream = {
    url: 'https://cdn.example/silent.m3u8',
    streamType: 'hls',
    variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a', hasAudio: false }],
    audioTracks: [],
  };
  const oneAudioStream = {
    url: 'https://cdn.example/one.m3u8',
    streamType: 'hls',
    variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a' }],
    audioTracks: [{ language: 'deu', url: 'https://cdn.example/de.m3u8' }],
  };
  const twoAudioStream = {
    url: 'https://cdn.example/two.m3u8',
    streamType: 'hls',
    variants: [{ width: 1920, height: 1080, codecs: 'avc1.64002a' }],
    audioTracks: [
      { language: 'deu', url: 'https://cdn.example/de.m3u8' },
      { language: 'eng', url: 'https://cdn.example/en.m3u8' },
    ],
  };
  const unprobedStream = {
    url: 'https://cdn.example/unprobed.m3u8',
    streamType: 'hls',
    variants: [],
    audioTracks: [],
  };

  assert.equal(countCandidateAudioTracks(noAudioStream), 0);
  assert.equal(countCandidateAudioTracks(oneAudioStream), 1);
  assert.equal(countCandidateAudioTracks(twoAudioStream), 2);
  assert.equal(countCandidateAudioTracks(unprobedStream), null);

  // Force no audio (0)
  const noneRule = { ...DEFAULT_GLOBAL_FILTER, ...buildAudioConstraintFields('none') };
  assert.equal(normalizeAudioConstraint(noneRule).mode, 'none');
  assert.equal(evaluateFilter(noAudioStream, noneRule, {}).accepted, true);
  assert.equal(evaluateFilter(oneAudioStream, noneRule, {}).accepted, false);
  assert.equal(evaluateFilter(twoAudioStream, noneRule, {}).accepted, false);

  // Force exactly 1 audio stream
  const exact1Rule = { ...DEFAULT_GLOBAL_FILTER, ...buildAudioConstraintFields('exact', 1) };
  assert.equal(normalizeAudioConstraint(exact1Rule).mode, 'exact');
  assert.equal(evaluateFilter(noAudioStream, exact1Rule, {}).accepted, false);
  assert.equal(evaluateFilter(oneAudioStream, exact1Rule, {}).accepted, true);
  assert.equal(evaluateFilter(twoAudioStream, exact1Rule, {}).accepted, false);

  // Force exactly 2 audio streams
  const exact2Rule = { ...DEFAULT_GLOBAL_FILTER, ...buildAudioConstraintFields('exact', 2) };
  assert.equal(evaluateFilter(oneAudioStream, exact2Rule, {}).accepted, false);
  assert.equal(evaluateFilter(twoAudioStream, exact2Rule, {}).accepted, true);

  // At least 2 audio streams
  const atLeast2Rule = { ...DEFAULT_GLOBAL_FILTER, ...buildAudioConstraintFields('at_least', 2) };
  assert.equal(evaluateFilter(oneAudioStream, atLeast2Rule, {}).accepted, false);
  assert.equal(evaluateFilter(twoAudioStream, atLeast2Rule, {}).accepted, true);

  // At most 1 audio stream
  const atMost1Rule = { ...DEFAULT_GLOBAL_FILTER, ...buildAudioConstraintFields('at_most', 1) };
  assert.equal(evaluateFilter(noAudioStream, atMost1Rule, {}).accepted, true);
  assert.equal(evaluateFilter(oneAudioStream, atMost1Rule, {}).accepted, true);
  assert.equal(evaluateFilter(twoAudioStream, atMost1Rule, {}).accepted, false);

  // Unprobed HLS stream is not falsely rejected before probing populates track counts
  assert.equal(evaluateFilter(unprobedStream, exact2Rule, {}).accepted, true);

  // Legacy requireAudio: true still normalizes to at_least 1
  const legacy = normalizeAudioConstraint({ requireAudio: true });
  assert.equal(legacy.mode, 'at_least');
  assert.equal(legacy.min, 1);
});

test('cloneDomainRule deep-clones an existing domain rule onto a new domain without mutating source', () => {
  const domains = {
    '*.example.org': {
      enabled: true,
      allowedTypes: ['hls'],
      minHeight: 720,
      minAudioTracks: 2,
      maxAudioTracks: 2,
      autoDownload: true,
    },
  };
  const res = cloneDomainRule(domains, '*.example.org', '  *.Other-Site.NET ');
  assert.equal(res.ok, true);
  assert.equal(res.pattern, '*.other-site.net');
  assert.deepEqual(res.domains['*.other-site.net'], domains['*.example.org']);

  // Mutating the clone must not mutate the source rule
  res.domains['*.other-site.net'].allowedTypes.push('dash');
  assert.deepEqual(domains['*.example.org'].allowedTypes, ['hls']);

  // Rejects empty or identical target domain
  assert.equal(cloneDomainRule(domains, '*.example.org', '').ok, false);
  assert.equal(cloneDomainRule(domains, '*.example.org', '*.example.org').ok, false);
});

test('evaluateFilter enforces probed mediaInfo codec, bitrate and audio channel criteria', () => {
  const rule = {
    ...DEFAULT_GLOBAL_FILTER,
    allowedVideoCodecs: ['hevc', 'av1'],
    allowedAudioCodecs: ['eac3', 'opus'],
    minBitrateKbps: 2000,
    minAudioChannels: 6,
  };

  const goodProbed = {
    url: 'https://cdn.example/master.m3u8',
    streamType: 'hls',
    mediaInfo: {
      vcodec: 'hevc',
      acodec: 'eac3',
      channels: '5.1',
      channelCount: 6,
      bitrateKbps: 4500,
      width: 1920,
      height: 1080,
      audioCount: 2,
    },
  };
  assert.equal(evaluateFilter(goodProbed, rule, {}).accepted, true);

  const wrongVcodec = { ...goodProbed, mediaInfo: { ...goodProbed.mediaInfo, vcodec: 'h264' } };
  assert.equal(evaluateFilter(wrongVcodec, rule, {}).accepted, false);

  const wrongAcodec = { ...goodProbed, mediaInfo: { ...goodProbed.mediaInfo, acodec: 'aac' } };
  assert.equal(evaluateFilter(wrongAcodec, rule, {}).accepted, false);

  const lowBitrate = { ...goodProbed, mediaInfo: { ...goodProbed.mediaInfo, bitrateKbps: 800 } };
  assert.equal(evaluateFilter(lowBitrate, rule, {}).accepted, false);

  const stereoOnly = { ...goodProbed, mediaInfo: { ...goodProbed.mediaInfo, channels: '2.0', channelCount: 2 } };
  assert.equal(evaluateFilter(stereoOnly, rule, {}).accepted, false);
});

test('filterRequiresInternalProbe requests manifest/first-block sample only when active rules need unknown stream internals', () => {
  const codecRule = { ...DEFAULT_GLOBAL_FILTER, allowedVideoCodecs: ['hevc'] };
  const unprobedProg = { url: 'https://cdn.example/movie.mp4', streamType: 'progressive', sizeBytes: 5_000_000 };
  const req1 = filterRequiresInternalProbe(codecRule, unprobedProg);
  assert.equal(req1.needsSample, true);

  // Already probed candidate does not trigger another sample download
  const probedProg = {
    ...unprobedProg,
    internalProbed: true,
    mediaInfo: { vcodec: 'hevc', acodec: 'aac', channels: '2.0', channelCount: 2, durationSeconds: 120, hasVideo: true, audioCount: 1 },
  };
  const req2 = filterRequiresInternalProbe(codecRule, probedProg);
  assert.equal(req2.needsSample, false);
  assert.equal(req2.needsManifest, false);

  // Duration and requireVideo honor probed mediaInfo
  const durRule = { ...DEFAULT_GLOBAL_FILTER, minDurationSeconds: 60, requireVideo: true };
  assert.equal(filterRequiresInternalProbe(durRule, unprobedProg).needsSample, true);
  assert.equal(
    evaluateFilter({ ...unprobedProg, mediaInfo: { durationSeconds: 12, hasVideo: true } }, durRule, {}).accepted,
    false,
  );
  assert.equal(
    evaluateFilter({ ...unprobedProg, mediaInfo: { durationSeconds: 120, hasVideo: false } }, durRule, {}).accepted,
    false,
  );

  // Candidate already rejected by cheap URL/type/size filter never triggers sample download
  const tinyProg = { url: 'https://cdn.example/tiny.mp4', streamType: 'progressive', sizeBytes: 4096 };
  const reqTiny = filterRequiresInternalProbe(codecRule, tinyProg);
  assert.equal(reqTiny.needsSample, false);
  assert.equal(reqTiny.needsManifest, false);
});

test('multi-domain rules apply the same filter and preset across multiple hosts while preserving specificity', () => {
  const cfg = {
    global: { ...DEFAULT_GLOBAL_FILTER },
    domains: {
      '*.site-a.example': {
        enabled: true,
        domains: ['*.site-a.example', 'mirror.site-b.example', '*.site-c.org'],
        allowedTypes: ['hls'],
        minHeight: 720,
        templatePresetId: 'bilingual-de-en',
        defaultAudioLanguages: ['deu'],
        autoDownload: true,
      },
      'special.site-a.example': {
        enabled: true,
        minHeight: 1080,
      },
    },
  };

  assert.deepEqual(
    getRuleHostPatterns('*.site-a.example', cfg.domains['*.site-a.example']),
    ['*.site-a.example', 'mirror.site-b.example', '*.site-c.org'],
  );

  // Shared rule matches all three hosts
  const resB = resolveEffectiveFilter('mirror.site-b.example', cfg);
  assert.equal(resB.matchedPattern, 'mirror.site-b.example');
  assert.equal(resB.matchedRuleKey, '*.site-a.example');
  assert.equal(resB.templatePresetId, 'bilingual-de-en');
  assert.deepEqual(resB.defaultAudioLanguages, ['deu']);
  assert.equal(resB.autoDownload, true);

  const resC = resolveEffectiveFilter('watch.site-c.org', cfg);
  assert.equal(resC.matchedPattern, '*.site-c.org');
  assert.equal(resC.matchedRuleKey, '*.site-a.example');
  assert.equal(resC.minHeight, 720);

  // More specific exact host rule still outranks wildcard inside shared multi-domain rule
  const resExact = resolveEffectiveFilter('special.site-a.example', cfg);
  assert.equal(resExact.matchedPattern, 'special.site-a.example');
  assert.equal(resExact.minHeight, 1080);

  // Cloning a multi-domain rule scopes the clone solely to the new target domain
  const cloned = cloneDomainRule(cfg.domains, '*.site-a.example', 'fresh.example.net');
  assert.equal(cloned.ok, true);
  assert.deepEqual(getRuleHostPatterns(cloned.pattern, cloned.rule), ['fresh.example.net']);
});
