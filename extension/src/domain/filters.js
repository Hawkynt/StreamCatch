// Per-domain and global stream filter engine (spec §4).

import { extractUrlExtension, normalizeStreamUrl } from './streams.js';
import { normalizeVideoCodec, normalizeAudioCodec } from './naming.js';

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
  minAudioTracks: null,
  maxAudioTracks: null,
  minHeight: 0,
  allowedVideoCodecs: [],
  allowedAudioCodecs: [],
  minBitrateKbps: 0,
  minAudioChannels: 0,
  autoDownload: false,
  hideDrm: false,
});

const AUDIO_CODEC_RE = /(?:mp4a|aac|opus|ac-?3|ec-?3|vorbis|flac|mp3)/i;

export function countCandidateAudioTracks(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const st = candidate.streamType || '';
  if (st === 'subtitle') return 0;
  if (st === 'audio') return 1;

  const audioList = Array.isArray(candidate.audioTracks) ? candidate.audioTracks : [];
  if (audioList.length > 0) return audioList.length;
  if (candidate.mediaInfo && Number.isInteger(candidate.mediaInfo.audioCount)) {
    return candidate.mediaInfo.audioCount;
  }

  if (candidate.hasAudio === false) return 0;

  const variants = Array.isArray(candidate.variants) ? candidate.variants : [];
  if (variants.length > 0) {
    const hasMuxedAudio = variants.some((v) => v?.hasAudio === true || AUDIO_CODEC_RE.test(String(v?.codecs || '')));
    if (hasMuxedAudio) return 1;
    const allExplicitVideoOnly = variants.every((v) => v?.hasAudio === false || Boolean(v?.codecs));
    if (allExplicitVideoOnly) return 0;
  }

  return null;
}

export function normalizeAudioConstraint(rule = {}, { inheritWhenUnset = false } = {}) {
  const hasExplicit = rule && (
    rule.minAudioTracks !== undefined
    || rule.maxAudioTracks !== undefined
    || rule.requireAudio !== undefined
  );
  if (inheritWhenUnset && !hasExplicit) {
    return { mode: 'inherit', min: null, max: null, label: 'inherit' };
  }

  let min = null;
  if (rule?.minAudioTracks !== undefined && rule?.minAudioTracks !== null && rule?.minAudioTracks !== '') {
    const n = Number(rule.minAudioTracks);
    if (Number.isInteger(n) && n >= 0) min = n;
  } else if (rule?.requireAudio === true) {
    min = 1;
  }

  let max = null;
  if (rule?.maxAudioTracks !== undefined && rule?.maxAudioTracks !== null && rule?.maxAudioTracks !== '') {
    const n = Number(rule.maxAudioTracks);
    if (Number.isInteger(n) && n >= 0) max = n;
  }

  if (min === 0 && max === 0) {
    return { mode: 'none', min: 0, max: 0, label: 'No audio (0)' };
  }
  if (min !== null && max !== null) {
    if (min === max) {
      return { mode: 'exact', min, max, label: `Exactly ${min} audio` };
    }
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return { mode: 'range', min: lo, max: hi, label: `${lo}–${hi} audio` };
  }
  if (min !== null) {
    return { mode: 'at_least', min, max: null, label: `≥ ${min} audio` };
  }
  if (max !== null) {
    return { mode: 'at_most', min: null, max, label: `≤ ${max} audio` };
  }
  return { mode: 'any', min: null, max: null, label: 'Any audio' };
}

export function buildAudioConstraintFields(mode, countA = 1, countB = null) {
  const clamp = (v, fallback = 1) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  switch (mode) {
    case 'inherit':
      return {};
    case 'none':
      return { minAudioTracks: 0, maxAudioTracks: 0, requireAudio: false };
    case 'exact': {
      const n = clamp(countA, 1);
      return { minAudioTracks: n, maxAudioTracks: n, requireAudio: n >= 1 };
    }
    case 'at_least': {
      const n = clamp(countA, 1);
      return { minAudioTracks: n, maxAudioTracks: null, requireAudio: n >= 1 };
    }
    case 'at_most': {
      const n = clamp(countA, 1);
      return { minAudioTracks: null, maxAudioTracks: n, requireAudio: false };
    }
    case 'range': {
      const a = clamp(countA, 1);
      const b = clamp(countB, Math.max(a, 2));
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return { minAudioTracks: lo, maxAudioTracks: hi, requireAudio: lo >= 1 };
    }
    case 'any':
    default:
      return { minAudioTracks: null, maxAudioTracks: null, requireAudio: false };
  }
}

export function getRuleHostPatterns(ruleKey = '', rule = null) {
  const rawList = Array.isArray(rule?.domains) && rule.domains.length > 0
    ? rule.domains
    : String(ruleKey || '').split(',');
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const p = normalizeHostPattern(item);
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

export function cloneDomainRule(domains = {}, sourcePattern = '', targetPattern = '') {
  const srcKey = Object.keys(domains || {}).find((k) => k === sourcePattern || normalizeHostPattern(k) === normalizeHostPattern(sourcePattern));
  if (!srcKey || !domains[srcKey]) {
    return { ok: false, error: 'select a source domain rule to clone' };
  }
  const target = normalizeHostPattern(targetPattern);
  if (!target) {
    return { ok: false, error: 'enter a target domain or wildcard (e.g. *.example.org)' };
  }
  if (normalizeHostPattern(srcKey) === target) {
    return { ok: false, error: 'target domain must differ from the source domain' };
  }
  const cloned = JSON.parse(JSON.stringify(domains[srcKey]));
  delete cloned.domains;
  const nextDomains = { ...domains, [target]: cloned };
  return { ok: true, pattern: target, domains: nextDomains, rule: cloned };
}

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
  let matchedRuleKey = null;

  for (const [ruleKey, override] of Object.entries(domains)) {
    if (!override || typeof override !== 'object') continue;
    const patterns = getRuleHostPatterns(ruleKey, override);
    for (const pat of patterns) {
      const score = wildcardSpecificity(hostname, pat);
      if (score > bestScore) {
        bestScore = score;
        bestOverride = override;
        matchedPattern = pat;
        matchedRuleKey = ruleKey;
      }
    }
  }

  if (!bestOverride) return { ...base, matchedPattern: null, matchedRuleKey: null };
  const merged = { ...base };
  for (const [k, v] of Object.entries(bestOverride)) {
    if (v !== undefined) merged[k] = v;
  }
  merged.matchedPattern = matchedPattern;
  merged.matchedRuleKey = matchedRuleKey;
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

  const obsDuration = Number(candidate.durationSeconds) > 0
    ? Number(candidate.durationSeconds)
    : Number(candidate.mediaInfo?.durationSeconds || 0);
  if (r.minDurationSeconds > 0 && obsDuration > 0 && obsDuration < r.minDurationSeconds) {
    return {
      accepted: false,
      reason: `below minimum duration (${Math.round(obsDuration)}s < ${r.minDurationSeconds}s)`,
    };
  }

  if (r.requireVideo) {
    if (
      streamType === 'audio'
      || streamType === 'subtitle'
      || candidate.hasVideo === false
      || candidate.mediaInfo?.hasVideo === false
    ) {
      return { accepted: false, reason: 'requires a video stream' };
    }
  }

  const audioRule = normalizeAudioConstraint(r);
  if (audioRule.mode !== 'any') {
    const audioCount = countCandidateAudioTracks(candidate);
    if (audioCount !== null) {
      if (audioRule.mode === 'none' && audioCount > 0) {
        return { accepted: false, reason: `requires no audio streams (found ${audioCount})` };
      }
      if (audioRule.mode === 'exact' && audioCount !== audioRule.min) {
        return {
          accepted: false,
          reason: `requires exactly ${audioRule.min} audio stream${audioRule.min === 1 ? '' : 's'} (found ${audioCount})`,
        };
      }
      if (audioRule.min !== null && audioCount < audioRule.min) {
        return {
          accepted: false,
          reason: `requires at least ${audioRule.min} audio stream${audioRule.min === 1 ? '' : 's'} (found ${audioCount})`,
        };
      }
      if (audioRule.max !== null && audioCount > audioRule.max) {
        return {
          accepted: false,
          reason: `allows at most ${audioRule.max} audio stream${audioRule.max === 1 ? '' : 's'} (found ${audioCount})`,
        };
      }
    }
  }

  if (r.minHeight > 0) {
    const heights = [];
    if (Number(candidate.height) > 0) heights.push(Number(candidate.height));
    if (Number(candidate.mediaInfo?.height) > 0) heights.push(Number(candidate.mediaInfo.height));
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

  // First-block / manifest codec, bitrate and audio channel criteria
  const mi = candidate.mediaInfo || null;
  if (Array.isArray(r.allowedVideoCodecs) && r.allowedVideoCodecs.length > 0) {
    const allowed = new Set(r.allowedVideoCodecs.map((c) => normalizeVideoCodec(c)).filter(Boolean));
    const observed = [];
    if (mi?.vcodec) observed.push(normalizeVideoCodec(mi.vcodec));
    for (const v of candidate.variants || []) {
      if (v?.codecs) {
        const vc = normalizeVideoCodec(v.codecs);
        if (vc) observed.push(vc);
      }
    }
    const cleanObs = observed.filter(Boolean);
    if (cleanObs.length > 0 && !cleanObs.some((c) => allowed.has(c))) {
      return { accepted: false, reason: `video codec ${cleanObs[0]} not in allowed list (${[...allowed].join(', ')})` };
    }
  }

  if (Array.isArray(r.allowedAudioCodecs) && r.allowedAudioCodecs.length > 0) {
    const allowed = new Set(r.allowedAudioCodecs.map((c) => normalizeAudioCodec(c)).filter(Boolean));
    const observed = [];
    if (mi?.acodec) observed.push(normalizeAudioCodec(mi.acodec));
    for (const a of candidate.audioTracks || []) {
      if (a?.codec) {
        const ac = normalizeAudioCodec(a.codec);
        if (ac) observed.push(ac);
      }
    }
    const cleanObs = observed.filter(Boolean);
    if (cleanObs.length > 0 && !cleanObs.some((c) => allowed.has(c))) {
      return { accepted: false, reason: `audio codec ${cleanObs[0]} not in allowed list (${[...allowed].join(', ')})` };
    }
  }

  if (r.minBitrateKbps > 0) {
    const bitrates = [];
    if (Number(mi?.bitrateKbps) > 0) bitrates.push(Number(mi.bitrateKbps));
    for (const v of candidate.variants || []) {
      if (Number(v?.bandwidth) > 0) bitrates.push(Math.round(Number(v.bandwidth) / 1000));
    }
    if (bitrates.length > 0) {
      const maxKbps = Math.max(...bitrates);
      if (maxKbps < r.minBitrateKbps) {
        return { accepted: false, reason: `below minimum bitrate (${maxKbps} kbps < ${r.minBitrateKbps} kbps)` };
      }
    }
  }

  if (r.minAudioChannels > 0) {
    const chCounts = [];
    if (Number(mi?.channelCount) > 0) chCounts.push(Number(mi.channelCount));
    for (const a of candidate.audioTracks || []) {
      const rawCh = String(a?.channels || '').trim().split('/')[0];
      if (rawCh === '7.1') chCounts.push(8);
      else if (rawCh === '5.1') chCounts.push(6);
      else if (rawCh === '2.0') chCounts.push(2);
      else if (rawCh === '1.0') chCounts.push(1);
      else if (Number(rawCh) > 0) chCounts.push(Number(rawCh));
    }
    if (chCounts.length > 0) {
      const maxCh = Math.max(...chCounts);
      if (maxCh < r.minAudioChannels) {
        return { accepted: false, reason: `below minimum audio channels (${maxCh}ch < ${r.minAudioChannels}ch)` };
      }
    }
  }

  return { accepted: true, reason: null };
}

export function filterRequiresInternalProbe(rule, candidate, context = {}) {
  const none = { needsManifest: false, needsSample: false, reasons: [] };
  if (!rule || rule.enabled === false || !candidate?.url) return none;
  if (candidate.drm || candidate.internalProbed) return none;
  const st = candidate.streamType || '';
  if (st === 'subtitle' || st === 'segment' || st === 'extractor') return none;

  // Never download sample blocks for streams already rejected by cheap URL/type/size rules.
  if (!evaluateFilter(candidate, rule, context).accepted) return none;

  const r = { ...DEFAULT_GLOBAL_FILTER, ...rule };
  const mi = candidate.mediaInfo || null;
  const isManifestType = st === 'hls' || st === 'dash';
  const hasVariants = Array.isArray(candidate.variants) && candidate.variants.length > 0;
  let needsManifest = false;
  let needsSample = false;
  const reasons = [];

  if (Array.isArray(r.allowedVideoCodecs) && r.allowedVideoCodecs.length > 0) {
    const knownV = Boolean(mi?.vcodec) || (candidate.variants || []).some((v) => Boolean(v?.codecs && normalizeVideoCodec(v.codecs)));
    if (!knownV) {
      if (isManifestType && !hasVariants) needsManifest = true;
      needsSample = true;
      reasons.push('video codec');
    }
  }

  if (Array.isArray(r.allowedAudioCodecs) && r.allowedAudioCodecs.length > 0) {
    const knownA = Boolean(mi?.acodec) || (candidate.audioTracks || []).some((a) => Boolean(a?.codec && normalizeAudioCodec(a.codec)));
    if (!knownA) {
      if (isManifestType && !hasVariants) needsManifest = true;
      needsSample = true;
      reasons.push('audio codec');
    }
  }

  if (Number(r.minBitrateKbps) > 0) {
    const knownBr = Number(mi?.bitrateKbps) > 0 || (candidate.variants || []).some((v) => Number(v?.bandwidth) > 0);
    if (!knownBr) {
      if (isManifestType && !hasVariants) needsManifest = true;
      needsSample = true;
      reasons.push('bitrate');
    }
  }

  if (Number(r.minAudioChannels) > 0) {
    const knownCh = Number(mi?.channelCount) > 0 || (candidate.audioTracks || []).some((a) => Boolean(a?.channels));
    if (!knownCh) {
      if (isManifestType && !hasVariants) needsManifest = true;
      needsSample = true;
      reasons.push('audio channels');
    }
  }

  if (Number(r.minHeight) > 0) {
    const knownH = Number(candidate.height) > 0
      || Number(mi?.height) > 0
      || (candidate.variants || []).some((v) => Number(v?.height) > 0);
    if (!knownH) {
      if (isManifestType && !hasVariants) needsManifest = true;
      else needsSample = true;
      reasons.push('resolution');
    }
  }

  if (Number(r.minDurationSeconds) > 0) {
    const knownDur = Number(candidate.durationSeconds) > 0 || Number(mi?.durationSeconds) > 0;
    if (!knownDur) {
      if (isManifestType && !hasVariants) needsManifest = true;
      else needsSample = true;
      reasons.push('duration');
    }
  }

  if (r.requireVideo && st === 'progressive' && candidate.hasVideo === undefined && mi?.hasVideo === undefined) {
    needsSample = true;
    reasons.push('video presence');
  }

  const audioRule = normalizeAudioConstraint(r);
  if (audioRule.mode !== 'any' && countCandidateAudioTracks(candidate) === null) {
    if (isManifestType && !hasVariants) needsManifest = true;
    else needsSample = true;
    reasons.push('audio track count');
  }

  return { needsManifest, needsSample, reasons };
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

const ACTIVE_JOB_STATES = new Set(['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing']);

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
  const audioCount = countCandidateAudioTracks(candidate);
  const hasAudio = audioCount !== null
    ? audioCount > 0
    : (st === 'progressive' && candidate.hasAudio !== false);

  const audioFields = audioCount !== null && audioCount > 0
    ? buildAudioConstraintFields('at_least', audioCount)
    : (hasAudio ? buildAudioConstraintFields('at_least', 1) : buildAudioConstraintFields('any'));

  const rule = {
    enabled: true,
    allowedTypes: [st],
    requireVideo: isVideoType,
    ...audioFields,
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
