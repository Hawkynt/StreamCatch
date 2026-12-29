// Per-domain and global stream filter engine (spec §4).

import { extractUrlExtension, normalizeStreamUrl } from './streams.js';

export const DEFAULT_GLOBAL_FILTER = Object.freeze({
  enabled: true,
  minSizeBytes: 262144, // 256 KiB
  minDurationSeconds: 10,
  allowedTypes: ['hls', 'dash', 'progressive', 'audio', 'subtitle', 'extractor'],
  blockedExtensions: ['gif', 'webp', 'png', 'jpg', 'jpeg', 'svg', 'ico', 'woff2'],
  blockedUrlPatterns: [
    'doubleclick\\.net',
    'googlesyndication',
    '/ads/',
    'adserver',
    'beacon',
    'pixel',
    'preroll',
  ],
  hideSegmentsWhenManifestPresent: true,
  requireVideo: false,
  requireAudio: false,
  minHeight: 0,
  autoDownload: false,
  hideDrm: false,
});

function formatBytes(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

export function normalizeHostPattern(pattern) {
  return String(pattern || '').trim().toLowerCase().replace(/^\.+/, '');
}

function wildcardSpecificity(hostname, pattern) {
  const host = normalizeHostPattern(hostname);
  const pat = normalizeHostPattern(pattern);
  if (!host || !pat) return -1;
  if (pat === host) return 20000 + pat.length;
  const bareHost = host.replace(/^www\./, '');
  const barePat = pat.replace(/^www\./, '');
  if (bareHost && bareHost === barePat) return 10000 + pat.length;
  if (pat.startsWith('*.')) {
    const suffix = pat.slice(1); // ".example.com"
    if (host.endsWith(suffix) && host.length > suffix.length) {
      return pat.length;
    }
  }
  return -1;
}

export function resolveEffectiveFilter(hostname, filterConfig) {
  const base = { ...DEFAULT_GLOBAL_FILTER, ...(filterConfig?.global || {}) };
  const domains = filterConfig?.domains || {};
  let bestScore = -1;
  let bestOverride = null;
  let matchedPattern = null;

  for (const [pattern, override] of Object.entries(domains)) {
    if (!override || typeof override !== 'object') continue;
    const score = wildcardSpecificity(hostname, pattern);
    if (score > bestScore) {
      bestScore = score;
      bestOverride = override;
      matchedPattern = pattern;
    }
  }

  if (!bestOverride) return { ...base, matchedPattern: null };
  const merged = { ...base };
  for (const [k, v] of Object.entries(bestOverride)) {
    if (v !== undefined) merged[k] = v;
  }
  merged.matchedPattern = matchedPattern;
  return merged;
}

function matchesPattern(url, pattern) {
  try {
    return new RegExp(pattern, 'i').test(url);
  } catch {
    return url.toLowerCase().includes(String(pattern).toLowerCase());
  }
}

export function evaluateFilter(candidate, rule, context = {}) {
  const r = { ...DEFAULT_GLOBAL_FILTER, ...(rule || {}) };
  if (r.enabled === false) {
    return { accepted: false, reason: 'domain muted by filter rule' };
  }

  const streamType = candidate.streamType || '';
  if (candidate.drm && r.hideDrm) {
    return { accepted: false, reason: `DRM stream hidden (${candidate.drmReason || 'DRM'})` };
  }

  if (streamType === 'segment' && r.hideSegmentsWhenManifestPresent && context.hasManifest) {
    return { accepted: false, reason: 'raw segment hidden because manifest is present' };
  }

  if (candidate.url && context.masterChildUrls instanceof Set && context.masterChildUrls.has(candidate.url)) {
    return { accepted: false, reason: 'covered by detected master playlist' };
  }

  if (Array.isArray(r.allowedTypes) && !r.allowedTypes.includes(streamType)) {
    return { accepted: false, reason: `blocked stream type: ${streamType || 'unknown'}` };
  }

  const ext = candidate.extension || extractUrlExtension(candidate.url || '');
  if (!candidate.confirmedByHeader && ext && Array.isArray(r.blockedExtensions) && r.blockedExtensions.includes(ext.toLowerCase())) {
    return { accepted: false, reason: `blocked extension: .${ext}` };
  }

  if (candidate.url && Array.isArray(r.allowedUrlPatterns) && r.allowedUrlPatterns.length > 0) {
    const ok = r.allowedUrlPatterns.some((pat) => pat && matchesPattern(candidate.url, pat));
    if (!ok) {
      return { accepted: false, reason: 'did not match any allowed pattern' };
    }
  }

  if (candidate.url && Array.isArray(r.blockedUrlPatterns)) {
    for (const pat of r.blockedUrlPatterns) {
      if (pat && matchesPattern(candidate.url, pat)) {
        return { accepted: false, reason: `matched blocked pattern: ${pat}` };
      }
    }
  }

  // Manifests (hls/dash), extractor entries, and subtitles are exempt from raw byte-size threshold.
  const sizeExempt = streamType === 'hls' || streamType === 'dash' || streamType === 'subtitle' || streamType === 'extractor';
  if (!sizeExempt && r.minSizeBytes > 0 && Number(candidate.sizeBytes) > 0 && candidate.sizeBytes < r.minSizeBytes) {
    return {
      accepted: false,
      reason: `below minimum size (${formatBytes(candidate.sizeBytes)} < ${formatBytes(r.minSizeBytes)})`,
    };
  }

  if (r.minDurationSeconds > 0 && Number(candidate.durationSeconds) > 0 && candidate.durationSeconds < r.minDurationSeconds) {
    return {
      accepted: false,
      reason: `below minimum duration (${Math.round(candidate.durationSeconds)}s < ${r.minDurationSeconds}s)`,
    };
  }

  if (r.requireVideo) {
    if (streamType === 'audio' || streamType === 'subtitle' || candidate.hasVideo === false) {
      return { accepted: false, reason: 'requires a video stream' };
    }
  }

  if (r.requireAudio) {
    const audioList = Array.isArray(candidate.audioTracks) ? candidate.audioTracks : [];
    const variants = Array.isArray(candidate.variants) ? candidate.variants : [];
    const hasAudioCodec = (codecs) => /(?:mp4a|aac|opus|ac-?3|ec-?3|vorbis|flac|mp3)/i.test(String(codecs || ''));
    const hasSeparateAudio = audioList.length > 0;
    const hasMuxedAudio = variants.some((v) => v.hasAudio === true || hasAudioCodec(v.codecs));
    const explicitlyNoAudio = candidate.hasAudio === false
      || (variants.length > 0 && !hasSeparateAudio && !hasMuxedAudio && variants.every((v) => v.hasAudio === false || Boolean(v.codecs)));

    if (streamType === 'subtitle' || explicitlyNoAudio) {
      return { accepted: false, reason: 'requires at least one audio stream alongside video' };
    }
  }

  if (r.minHeight > 0) {
    const heights = [];
    if (Number(candidate.height) > 0) heights.push(Number(candidate.height));
    if (Array.isArray(candidate.variants)) {
      for (const v of candidate.variants) {
        if (Number(v?.height) > 0) heights.push(Number(v.height));
      }
    }
    if (heights.length > 0) {
      const maxH = Math.max(...heights);
      if (maxH < r.minHeight) {
        return { accepted: false, reason: `below minimum resolution (${maxH}p < ${r.minHeight}p)` };
      }
    }
  }

  return { accepted: true, reason: null };
}

export function shouldAutoDownload(candidate, rule, context = {}, seenUrls = new Set()) {
  if (!rule?.autoDownload) return { auto: false, reason: 'auto-download disabled' };
  if (!candidate?.url) return { auto: false, reason: 'missing url' };
  if (candidate.drm) return { auto: false, reason: 'DRM-protected streams cannot be downloaded' };
  if (candidate.isLive) return { auto: false, reason: 'live streams require explicit recording' };
  if (seenUrls instanceof Set) {
    const norm = normalizeStreamUrl(candidate.url);
    if (seenUrls.has(candidate.url) || seenUrls.has(norm)) {
      return { auto: false, reason: 'already queued' };
    }
    if (Array.isArray(candidate.variants)) {
      for (const v of candidate.variants) {
        if (v?.url && (seenUrls.has(v.url) || seenUrls.has(normalizeStreamUrl(v.url)))) {
          return { auto: false, reason: 'already queued' };
        }
      }
    }
  }
  const verdict = evaluateFilter(candidate, rule, context);
  if (!verdict.accepted) return { auto: false, reason: verdict.reason };
  return { auto: true, reason: null };
}

const ACTIVE_JOB_STATES = new Set(['queued', 'probing', 'downloading', 'recording', 'muxing']);

export function findDuplicateJob(candidateJob, existingJobs = [], { includeDone = false } = {}) {
  if (!candidateJob || !Array.isArray(existingJobs) || existingJobs.length === 0) return null;
  const targetUrls = new Set();
  for (const raw of [candidateJob.sourceUrl, candidateJob.videoUrl, candidateJob.video?.url]) {
    if (raw) targetUrls.add(normalizeStreamUrl(raw));
  }
  const targetName = String(candidateJob.filename || '').trim().toLowerCase();
  const targetContainer = String(candidateJob.container || 'mkv').trim().toLowerCase();

  for (const j of existingJobs) {
    if (!j) continue;
    const isMatchableState = ACTIVE_JOB_STATES.has(j.state) || (includeDone && j.state === 'done');
    if (!isMatchableState) continue;

    for (const raw of [j.sourceUrl, j.videoUrl]) {
      if (raw && targetUrls.has(normalizeStreamUrl(raw))) {
        return j;
      }
    }
    if (targetName && j.filename) {
      const jName = String(j.filename).trim().toLowerCase();
      const jCont = String(j.container || 'mkv').trim().toLowerCase();
      if (jName === targetName && jCont === targetContainer) {
        return j;
      }
    }
  }
  return null;
}

export function deriveSimilarDomainRule(candidate = {}) {
  const st = candidate.streamType || 'hls';
  const audioList = Array.isArray(candidate.audioTracks) ? candidate.audioTracks : [];
  const variants = Array.isArray(candidate.variants) ? candidate.variants : [];
  const hasAudioCodec = (codecs) => /(?:mp4a|aac|opus|ac-?3|ec-?3|vorbis|flac|mp3)/i.test(String(codecs || ''));

  const isVideoType = st === 'hls' || st === 'dash' || st === 'progressive' || st === 'extractor';
  const hasAudio = st === 'audio'
    || audioList.length > 0
    || variants.some((v) => v.hasAudio === true || hasAudioCodec(v.codecs))
    || (st === 'progressive' && candidate.hasAudio !== false);

  const rule = {
    enabled: true,
    allowedTypes: [st],
    requireVideo: isVideoType,
    requireAudio: hasAudio,
  };

  const dur = Number(candidate.durationSeconds || 0);
  if (dur > 0) {
    const floor = Math.max(10, Math.min(120, Math.round((dur * 0.25) / 5) * 5));
    rule.minDurationSeconds = floor;
  }

  const sizeExempt = st === 'hls' || st === 'dash' || st === 'subtitle' || st === 'extractor';
  const sz = Number(candidate.sizeBytes || 0);
  if (!sizeExempt && sz > 0) {
    const floor = Math.max(262144, Math.min(10 * 1048576, Math.round((sz * 0.25) / 65536) * 65536));
    rule.minSizeBytes = floor;
  }

  return rule;
}
