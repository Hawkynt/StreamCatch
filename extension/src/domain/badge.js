// Pure toolbar badge state formatting, claimed-stream hiding, and navigation rules (spec §9).
import { normalizeStreamUrl } from './streams.js';

const CLAIMED_JOB_STATES = new Set(['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing', 'done']);
const RELEASED_JOB_STATES = new Set(['cancelled', 'failed']);

export function claimedUrlSetFromJobs(jobs = [], localClaimed = new Map()) {
  const claimed = new Set();
  const stateByJobId = new Map();

  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j) continue;
    if (j.id) stateByJobId.set(j.id, j.state);
    if (j.sourceUrl && CLAIMED_JOB_STATES.has(j.state)) {
      claimed.add(normalizeStreamUrl(j.sourceUrl));
    }
  }

  const entries = localClaimed instanceof Map
    ? [...localClaimed.entries()]
    : Object.entries(localClaimed || {});

  for (const [rawUrl, info] of entries) {
    const jobId = info?.jobId;
    if (jobId && stateByJobId.has(jobId) && RELEASED_JOB_STATES.has(stateByJobId.get(jobId))) {
      continue;
    }
    claimed.add(normalizeStreamUrl(rawUrl));
  }

  return claimed;
}

export function excludeClaimedStreams(streams, claimedUrls) {
  const list = Array.isArray(streams) ? streams : [];
  if (!(claimedUrls instanceof Set) || claimedUrls.size === 0) return list;
  return list.filter((s) => {
    if (!s?.url) return true;
    if (claimedUrls.has(normalizeStreamUrl(s.url))) return false;
    if (Array.isArray(s.variants) && s.variants.some((v) => v?.url && claimedUrls.has(normalizeStreamUrl(v.url)))) {
      return false;
    }
    return true;
  });
}

export function computeBadgeState(acceptedStreams) {
  const list = Array.isArray(acceptedStreams) ? acceptedStreams : [];
  const downloadable = list.filter((s) => !s?.drm).length;
  const drmCount = list.filter((s) => Boolean(s?.drm)).length;

  if (downloadable > 0) {
    const text = downloadable > 99 ? '99+' : String(downloadable);
    return {
      text,
      color: '#0EA5E9',
      textColor: '#FFFFFF',
      title: `StreamCatch — ${downloadable} ${downloadable === 1 ? 'stream' : 'streams'} detected`,
    };
  }

  if (drmCount > 0) {
    return {
      text: 'DRM',
      color: '#64748B',
      textColor: '#FFFFFF',
      title: `StreamCatch — ${drmCount} DRM-protected ${drmCount === 1 ? 'stream' : 'streams'} (unsupported)`,
    };
  }

  return {
    text: '',
    color: '#0EA5E9',
    textColor: '#FFFFFF',
    title: 'StreamCatch — no streams detected',
  };
}

export function isDocumentNavigation(prevUrl, nextUrl) {
  if (!prevUrl || !nextUrl) return Boolean(nextUrl && prevUrl !== nextUrl);
  try {
    const a = new URL(prevUrl);
    const b = new URL(nextUrl);
    return a.origin !== b.origin || a.pathname !== b.pathname || a.search !== b.search;
  } catch {
    return prevUrl !== nextUrl;
  }
}
