// Cross-platform tab-title filename derivation and opaque stream-ID rejection (spec §5).

const GENERIC_STREAM_TOKENS = new Set([
  'index', 'master', 'playlist', 'manifest', 'stream', 'video', 'audio', 'media',
  'chunklist', 'prog_index', 'videoplayback', 'watch', 'embed', 'player', 'init',
  'segment', 'chunk', 'hls', 'dash', 'mpd', 'm3u8', 'live', 'vod', 'default',
]);

const KNOWN_SITE_SUFFIXES = new Set([
  'youtube', 'vimeo', 'twitch', 'dailymotion', 'peertube', 'odysee', 'rumble',
  'bilibili', 'nebula', 'coursera', 'udemy', 'ted', 'vimeo.com', 'youtube.com',
]);

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURE_HEX_RE = /^[0-9a-f]{12,}$/i;
const SEG_ID_RE = /^(?:seg|chunk|frag|chunklist|media|stream|vid|aud)[-_]?[0-9a-z]+$/i;

export function isOpaqueStreamId(raw) {
  const s = String(raw || '').trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (GENERIC_STREAM_TOKENS.has(lower)) return true;
  if (UUID_RE.test(s)) return true;
  if (/^\d+$/.test(s)) return true;
  if (PURE_HEX_RE.test(s)) return true;
  if (SEG_ID_RE.test(s)) return true;
  if (!/\s/.test(s) && s.length >= 12) {
    const digits = (s.match(/\d/g) || []).length;
    const hex = (s.match(/[0-9a-f]/gi) || []).length;
    if (digits / s.length >= 0.4 || hex / s.length >= 0.85) return true;
  }
  return false;
}

function domainBrandTokens(domain) {
  const host = String(domain || '').toLowerCase().replace(/^www\./, '');
  const parts = host.split('.').filter((p) => p && p.length > 2 && p !== 'com' && p !== 'org' && p !== 'net' && p !== 'edu' && p !== 'gov');
  return new Set([host, ...parts]);
}

export function cleanTabTitle(tabTitle, domain = '') {
  let t = String(tabTitle || '').trim();
  if (!t) return '';
  // Strip leading notification counters like "(3) " or "[2] "
  t = t.replace(/^\(\d+\+?\)\s+/, '').trim();

  const separators = [' - ', ' | ', ' — ', ' – ', ' · ', ' :: '];
  const brands = domainBrandTokens(domain);

  for (const sep of separators) {
    const idx = t.lastIndexOf(sep);
    if (idx <= 0) continue;
    const left = t.slice(0, idx).trim();
    const right = t.slice(idx + sep.length).trim();
    const rightLower = right.toLowerCase();
    const matchesBrand = KNOWN_SITE_SUFFIXES.has(rightLower)
      || [...brands].some((b) => rightLower === b || rightLower.startsWith(`${b} `) || rightLower.includes(b));
    if (left && matchesBrand) {
      t = left;
      break;
    }
  }
  return t.trim();
}

export function sanitizeFilename(raw, maxLen = 180) {
  let s = String(raw || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading/trailing dots and spaces (Windows requirement)
  s = s.replace(/^[.\s]+|[.\s]+$/g, '');
  // Collapse repeated dashes created by punctuation cleanup
  s = s.replace(/-{2,}/g, '-').trim();

  if (!s) return 'stream';
  if (WINDOWS_RESERVED.test(s)) s = `${s}_`;
  if (s.length > maxLen) {
    s = s.slice(0, maxLen).replace(/[.\s]+$/g, '');
  }
  return s || 'stream';
}

function extractDispositionFilename(headerValue) {
  if (!headerValue) return '';
  const utf8Match = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(headerValue);
  if (utf8Match) {
    try { return decodeURIComponent(utf8Match[1].trim()); } catch { /* ignore */ }
  }
  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(headerValue);
  return plainMatch ? plainMatch[1].trim() : '';
}

function stripExtension(name) {
  const s = String(name || '').trim();
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

function urlBasename(url) {
  try {
    const pathname = new URL(url).pathname;
    const raw = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
    return stripExtension(raw);
  } catch {
    return '';
  }
}

function formatUtcTimestamp(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

function formatUtcDate(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function deriveFilename({
  pageMeta = null,
  tabTitle = '',
  contentDisposition = '',
  url = '',
  resolution = '',
  domain = '',
  template = '{title}',
  now = new Date(),
} = {}) {
  const metaCandidates = pageMeta
    ? [pageMeta.videoTitle, pageMeta.ogTitle, pageMeta.twitterTitle, pageMeta.heading]
    : [];

  let chosenTitle = '';
  for (const c of metaCandidates) {
    const cleaned = cleanTabTitle(c, domain);
    if (cleaned && !isOpaqueStreamId(cleaned)) {
      chosenTitle = cleaned;
      break;
    }
  }

  if (!chosenTitle) {
    const cleanedTab = cleanTabTitle(tabTitle, domain);
    if (cleanedTab && !isOpaqueStreamId(cleanedTab)) {
      chosenTitle = cleanedTab;
    }
  }

  if (!chosenTitle && contentDisposition) {
    const disp = stripExtension(extractDispositionFilename(contentDisposition));
    if (disp && !isOpaqueStreamId(disp)) chosenTitle = disp;
  }

  if (!chosenTitle && url) {
    const base = urlBasename(url);
    if (base && !isOpaqueStreamId(base)) chosenTitle = base;
  }

  const cleanDomain = String(domain || '').replace(/^www\./i, '') || 'stream';
  if (!chosenTitle) {
    return sanitizeFilename(`${cleanDomain}-${formatUtcTimestamp(now)}`);
  }

  const tokens = {
    title: chosenTitle,
    domain: cleanDomain,
    resolution: resolution || '',
    date: formatUtcDate(now),
  };

  let rendered = String(template || '{title}')
    .replace(/\s*[\[\(]\{(\w+)\}[\]\)]/g, (whole, key) => (tokens[key] ? whole.replace(`{${key}}`, tokens[key]) : ''))
    .replace(/\{(\w+)\}/g, (_, key) => tokens[key] ?? '');

  return sanitizeFilename(rendered);
}
