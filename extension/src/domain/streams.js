// Pure stream classification, header filtering and candidate deduplication (spec §3.1).

const RELEVANT_HEADERS = new Map([
  ['cookie', 'Cookie'],
  ['referer', 'Referer'],
  ['origin', 'Origin'],
  ['user-agent', 'User-Agent'],
  ['authorization', 'Authorization'],
]);

const EXT_GROUPS = [
  ['hls', new Set(['m3u8'])],
  ['dash', new Set(['mpd'])],
  ['segment', new Set(['ts', 'm4s', 'cmfv', 'cmfa', 'fmp4'])],
  ['progressive', new Set(['mp4', 'm4v', 'webm', 'mkv', 'mov', 'flv', 'ogv'])],
  ['audio', new Set(['m4a', 'mp3', 'aac', 'opus', 'ogg', 'flac', 'wav'])],
  ['subtitle', new Set(['vtt', 'srt', 'ttml', 'dfxp', 'ass', 'ssa'])],
];

const SEGMENT_PATH_RE = /(?:^|\/)(?:seg|chunk|frag)[-_]?\d+/i;

export function extractUrlExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const base = pathname.slice(pathname.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    if (dot <= 0) return '';
    return base.slice(dot + 1).toLowerCase();
  } catch {
    return '';
  }
}

export function classifyStream(url, contentType = '') {
  if (!url || typeof url !== 'string') return null;
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = extractUrlExtension(url);

  if (mime === 'application/vnd.apple.mpegurl' || mime === 'application/x-mpegurl' || mime === 'audio/mpegurl') {
    return { streamType: 'hls', extension: ext || 'm3u8' };
  }
  if (mime === 'application/dash+xml') {
    return { streamType: 'dash', extension: ext || 'mpd' };
  }
  if (mime === 'video/mp2t' || mime === 'video/iso.segment') {
    return { streamType: 'segment', extension: ext || 'ts' };
  }
  if (mime === 'text/vtt' || mime === 'application/x-subrip' || mime === 'application/ttml+xml' || mime === 'text/x-ssa') {
    return { streamType: 'subtitle', extension: ext || 'vtt' };
  }

  for (const [streamType, exts] of EXT_GROUPS) {
    if (ext && exts.has(ext)) return { streamType, extension: ext };
  }

  try {
    const u = new URL(url);
    if (SEGMENT_PATH_RE.test(u.pathname) || (u.searchParams.has('range') && (mime.startsWith('video/') || mime.startsWith('audio/')))) {
      return { streamType: 'segment', extension: ext || 'm4s' };
    }
  } catch {
    // ignore malformed URL
  }

  if (mime.startsWith('video/')) {
    return { streamType: 'progressive', extension: ext || mime.slice(6).replace(/^x-/, '') };
  }
  if (mime.startsWith('audio/')) {
    return { streamType: 'audio', extension: ext || mime.slice(6).replace(/^x-/, '') };
  }
  return null;
}

export function extractRelevantHeaders(headerList) {
  const out = {};
  if (!Array.isArray(headerList)) return out;
  for (const entry of headerList) {
    if (!entry || typeof entry.name !== 'string') continue;
    const canonical = RELEVANT_HEADERS.get(entry.name.toLowerCase());
    if (canonical && entry.value !== undefined && entry.value !== null && entry.value !== '') {
      out[canonical] = String(entry.value);
    }
  }
  return out;
}

export function parseContentRangeTotal(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const m = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(headerValue.trim());
  if (!m) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) && total >= 0 ? total : null;
}

export function normalizeStreamUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return String(url || '');
  }
}

export function mergeCandidate(existing, incoming) {
  const sizeBytes = Number(incoming.sizeBytes) > 0 ? Number(incoming.sizeBytes) : (existing.sizeBytes || 0);
  const durationSeconds = Number(incoming.durationSeconds) > 0 ? Number(incoming.durationSeconds) : (existing.durationSeconds || 0);
  return {
    ...existing,
    ...incoming,
    id: existing.id,
    url: existing.url,
    sizeBytes,
    durationSeconds,
    headers: { ...(existing.headers || {}), ...(incoming.headers || {}) },
    firstSeen: existing.firstSeen,
    lastSeen: incoming.lastSeen ?? existing.lastSeen,
  };
}
