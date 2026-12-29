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

const CLUTTER_TOKEN_RE = /^(?:2160p|1080p|1080i|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|web[-.]?dl|web[-.]?rip|web|blu[-.]?ray|bd[-.]?rip|br[-.]?rip|dvd[-.]?rip|hdtv|remux|hdr10\+?|hdr|dv|dovi|10bit|8bit|x264|x265|h\.?264|h\.?265|hevc|avc|av1|vp9|xvid|divx|aac\d*(?:\.\d)?|ddp\d*(?:\.\d)?|dd\d*(?:\.\d)?|e?ac-?3d?|dts(?:-?hd)?|truehd|atmos|flac|opus|mp3|proper|repack|internal|extended|uncut|unrated|directors?\.?cut|dual|multi|german|english|dl|ml|dubbed|subbed)$/i;
const LEADING_PLAYER_VERB_RE = /^(?:watch|stream|play|download|view|anschauen|sehen)\s+/i;

export function cleanReleaseClutter(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Strip leading/trailing bracketed release tags like [SubTeam] or [1080p] and leading player verbs ("Watch ...")
  s = s.replace(/^\[[^\]]+\]\s*/g, '').replace(/\s*\[[^\]]+\]$/g, '');
  s = s.replace(LEADING_PLAYER_VERB_RE, '').trim();
  // Convert dot/underscore release separators into spaces when the string has dot/underscore structure
  if ((s.match(/[._]/g) || []).length >= 2 && !/\s{2,}/.test(s)) {
    // Protect decimal audio channel tags like 5.1 / 7.1 / 2.0 before replacing dots
    s = s.replace(/([257])\.([01])(?![0-9])/g, '$1\x00$2');
    s = s.replace(/[._]+/g, ' ');
    s = s.replace(/\x00/g, '.');
  }
  const tokens = s.split(/\s+/).filter(Boolean);
  const kept = [];
  let hitTechToken = false;
  for (let i = 0; i < tokens.length; i++) {
    let tok = tokens[i];
    // Handle trailing "-GROUP" attached to a tech token (e.g. "DDP5.1-GROUP" or "AAC-RLS")
    const dashParts = tok.split('-');
    if (dashParts.length === 2 && CLUTTER_TOKEN_RE.test(dashParts[0]) && /^[A-Za-z0-9]{2,}$/.test(dashParts[1])) {
      hitTechToken = true;
      break;
    }
    if (CLUTTER_TOKEN_RE.test(tok)) {
      hitTechToken = true;
      continue;
    }
    // If we already hit tech tokens, drop a lone trailing release-group token
    if (hitTechToken && i === tokens.length - 1 && /^-?[A-Za-z0-9]{2,16}$/.test(tok)) {
      continue;
    }
    if (!hitTechToken) kept.push(tok);
  }
  return kept.join(' ').replace(/[\s-]+$/, '').trim() || s.trim();
}

function titleCaseSlug(slug) {
  return decodeURIComponent(String(slug || ''))
    .replace(/[-_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

export function parseEpisodeInfo(title = '', pageUrl = '') {
  const clean = cleanReleaseClutter(title);
  // S04E01 / S4E1
  let m = /^(.*?)\bS(\d{1,2})E(\d{1,3})\b/i.exec(clean);
  if (m) {
    return {
      show: m[1].replace(/[\s\-–—:|]+$/, '').trim() || clean,
      season: parseInt(m[2], 10),
      episode: parseInt(m[3], 10),
    };
  }
  // 4x01 / 04x02
  m = /^(.*?)\b(\d{1,2})x(\d{1,3})\b/i.exec(clean);
  if (m) {
    return {
      show: m[1].replace(/[\s\-–—:|]+$/, '').trim() || clean,
      season: parseInt(m[2], 10),
      episode: parseInt(m[3], 10),
    };
  }
  // Season 4 Episode 1 / Staffel 4 Episode 1
  m = /^(.*?)\b(?:season|staffel)\s*(\d{1,2})\s*(?:[-–—,|]*\s*)?(?:episode|folge|ep\.?)\s*(\d{1,3})\b/i.exec(clean);
  if (m) {
    return {
      show: m[1].replace(/[\s\-–—:|]+$/, '').trim() || clean,
      season: parseInt(m[2], 10),
      episode: parseInt(m[3], 10),
    };
  }
  // URL fallback: /series/<slug>/season-4/episode-1 or /<slug>/staffel-4/episode-1 or /serie/<slug>/4/2-...
  if (pageUrl) {
    try {
      const path = new URL(pageUrl).pathname;
      const u1 = /\/(?:series|serie|show|shows|tv|media)\/([^/]+)\/(?:season|staffel)-?(\d{1,2})\/(?:episode|folge|ep)-?(\d{1,3})/i.exec(path);
      if (u1) {
        return {
          show: titleCaseSlug(u1[1]),
          season: parseInt(u1[2], 10),
          episode: parseInt(u1[3], 10),
        };
      }
      const u2 = /\/(?:series|serie|show|shows|tv)\/([^/]+)\/(\d{1,2})\/(\d{1,3})(?:[-/]|$)/i.exec(path);
      if (u2) {
        return {
          show: titleCaseSlug(u2[1]),
          season: parseInt(u2[2], 10),
          episode: parseInt(u2[3], 10),
        };
      }
    } catch {
      // ignore invalid URL
    }
  }
  return { show: clean || title, season: null, episode: null };
}

export function normalizeVideoCodec(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (s.includes('av01') || s.includes('av1')) return 'av1';
  if (s.includes('hvc1') || s.includes('hev1') || s.includes('hevc') || s.includes('h265') || s.includes('x265')) return 'hevc';
  if (s.includes('avc1') || s.includes('h264') || s.includes('x264')) return 'h264';
  if (s.includes('vp09') || s.includes('vp9')) return 'vp9';
  if (s.includes('vp8')) return 'vp8';
  return s.split(',')[0].split('.')[0].replace(/[^a-z0-9]/g, '');
}

export function normalizeAudioCodec(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (s.includes('ec-3') || s.includes('eac3')) return 'eac3';
  if (s.includes('ac-3') || s.includes('ac3')) return 'ac3';
  if (s.includes('opus')) return 'opus';
  if (s.includes('flac')) return 'flac';
  if (s.includes('mp4a') || s.includes('aac')) return 'aac';
  if (s.includes('vorbis')) return 'vorbis';
  if (s.includes('mp3')) return 'mp3';
  return '';
}

export function normalizeChannels(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  const s = String(raw).trim().split('/')[0];
  if (s === '8' || s === '7.1') return '7.1';
  if (s === '6' || s === '5.1') return '5.1';
  if (s === '2' || s === '2.0' || s.toLowerCase() === 'stereo') return '2.0';
  if (s === '1' || s === '1.0' || s.toLowerCase() === 'mono') return '1.0';
  return s;
}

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

export function samePageUrl(a, b) {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname === ub.pathname && ua.search === ub.search;
  } catch {
    return a === b;
  }
}

export function selectFilenameContext(snapshot = null, live = null) {
  if (!snapshot || (!snapshot.pageUrl && !snapshot.tabTitle)) {
    return {
      tabTitle: live?.tabTitle || '',
      pageUrl: live?.pageUrl || '',
      domain: live?.domain || '',
      favIconUrl: live?.favIconUrl || '',
      pageMeta: live?.pageMeta || null,
    };
  }
  if (!live || !samePageUrl(snapshot.pageUrl, live.pageUrl)) {
    return {
      tabTitle: snapshot.tabTitle || '',
      pageUrl: snapshot.pageUrl || '',
      domain: snapshot.domain || '',
      favIconUrl: snapshot.favIconUrl || '',
      pageMeta: snapshot.pageMeta || null,
    };
  }
  return {
    tabTitle: live.tabTitle || snapshot.tabTitle || '',
    pageUrl: snapshot.pageUrl || live.pageUrl || '',
    domain: snapshot.domain || live.domain || '',
    favIconUrl: live.favIconUrl || snapshot.favIconUrl || '',
    pageMeta: live.pageMeta || snapshot.pageMeta || null,
  };
}

export function deriveFilename({
  pageMeta = null,
  tabTitle = '',
  pageUrl = '',
  contentDisposition = '',
  url = '',
  resolution = '',
  vcodec = '',
  acodec = '',
  channels = '',
  lang = '',
  container = '',
  cleanTitle = true,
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

  const displayTitle = cleanTitle ? cleanReleaseClutter(chosenTitle) : chosenTitle;
  const ep = parseEpisodeInfo(chosenTitle, pageUrl || url);

  const tokens = {
    title: displayTitle,
    show: ep.show || displayTitle,
    season: ep.season !== null ? ep.season : '',
    episode: ep.episode !== null ? ep.episode : '',
    domain: cleanDomain,
    resolution: resolution || '',
    vcodec: normalizeVideoCodec(vcodec),
    acodec: normalizeAudioCodec(acodec),
    channels: normalizeChannels(channels),
    lang: lang || '',
    date: formatUtcDate(now),
    ext: container || '',
  };

  const formatToken = (key, fmt) => {
    const val = tokens[key];
    if (val === '' || val === undefined || val === null) return '';
    if (fmt && /^0+$/.test(fmt) && Number.isFinite(Number(val))) {
      return String(val).padStart(fmt.length, '0');
    }
    return String(val);
  };

  // Strip trailing ".{ext}" so muxing appends the container extension exactly once
  const baseTemplate = String(template || '{title}').replace(/\.\{ext\}\s*$/i, '');

  let rendered = baseTemplate
    .replace(/\s*[\[\(]\{(\w+)(?::([^}]+))?\}[\]\)]/g, (whole, key, fmt) => {
      const v = formatToken(key, fmt);
      return v ? whole.replace(/\{[^}]+\}/, v) : '';
    })
    .replace(/\.\{(\w+)(?::([^}]+))?\}/g, (_, key, fmt) => {
      const v = formatToken(key, fmt);
      return v ? `.${v}` : '';
    })
    .replace(/\{(\w+)(?::([^}]+))?\}/g, (_, key, fmt) => formatToken(key, fmt));

  return sanitizeFilename(rendered);
}
