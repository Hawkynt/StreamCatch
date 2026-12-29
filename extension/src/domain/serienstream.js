// SerienStream (serienstream.to) series batch scraping domain logic (spec §12.3).
// Pure functions only: HTML text in, structured data out. No browser APIs, no I/O.
// Ported from the SSDOwnloader scraper (docs/SPEC.md §11).

import { sanitizeFilename } from './naming.js';
import { normalizeIso639 } from './languages.js';

export const SERIENSTREAM_HOSTS = Object.freeze(['serienstream.to', 'www.serienstream.to']);
export const SERIENSTREAM_BASE = 'https://serienstream.to';
export const MAX_RESOLVE_DEPTH = 6;

const VOE_PAIRS = Object.freeze(['@$', '^^', '~@', '%?', '*~', '!!', '#&']);
const FLAG_LABELS = Object.freeze({
  german: 'Deutsch',
  english: 'Englisch',
  italian: 'Italiano',
  french: 'Französisch',
  spanish: 'Spanisch',
});
const DOOD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function decodeEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = parseInt(code, 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => {
      const n = parseInt(code, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function stripTags(raw) {
  return decodeEntities(String(raw || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function titleCaseSlug(slug) {
  return decodeURIComponent(String(slug || ''))
    .replace(/[-_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function escapeRegExp(raw) {
  return String(raw || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSerienstreamUrl(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase();
    return SERIENSTREAM_HOSTS.includes(host);
  } catch {
    return false;
  }
}

// { slug, season, episode, kind: 'series'|'season'|'episode', baseUrl } | null
export function parseSerienstreamPageUrl(url) {
  let u;
  try {
    u = new URL(String(url || ''));
  } catch {
    return null;
  }
  if (!SERIENSTREAM_HOSTS.includes(u.hostname.toLowerCase())) return null;
  const slugMatch = /\/serie\/([^/?#]+)/.exec(u.pathname);
  if (!slugMatch) return null;
  const seasonMatch = /\/staffel-(\d+)/.exec(u.pathname);
  const episodeMatch = /\/episode-(\d+)/.exec(u.pathname);
  const slug = decodeURIComponent(slugMatch[1]);
  return {
    slug,
    season: seasonMatch ? parseInt(seasonMatch[1], 10) : null,
    episode: episodeMatch ? parseInt(episodeMatch[1], 10) : null,
    kind: episodeMatch ? 'episode' : (seasonMatch ? 'season' : 'series'),
    baseUrl: `${SERIENSTREAM_BASE}/serie/${slug}`,
  };
}

export function parseSeriesName(html, slug) {
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(String(html || ''));
  if (h1) {
    const text = stripTags(h1[1]);
    if (text) return text;
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  if (title) {
    const text = stripTags(title[1])
      .replace(/\s*\|\s*SerienStream.*$/i, '')
      .replace(/\s+Staffel\s+\d+\s*$/i, '')
      .trim();
    if (text) return text;
  }
  return titleCaseSlug(slug) || 'Series';
}

// [{ season, url }] sorted ascending, deduplicated.
export function parseSeasonLinks(html, slug) {
  const re = new RegExp(`href="/serie/${escapeRegExp(slug)}/staffel-(\\d+)"`, 'g');
  const bySeason = new Map();
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const season = parseInt(m[1], 10);
    if (Number.isFinite(season) && !bySeason.has(season)) {
      bySeason.set(season, { season, url: `${SERIENSTREAM_BASE}/serie/${slug}/staffel-${season}` });
    }
  }
  return [...bySeason.values()].sort((a, b) => a.season - b.season);
}

function extractTaggedText(html, className, closeTag) {
  // Matches <tag ... class="...className..." ...>inner</tag>; prefers the title attribute.
  const tagRe = new RegExp(`<([a-z0-9]+)\\b[^>]*class="[^"]*\\b${escapeRegExp(className)}\\b[^"]*"[^>]*>([\\s\\S]*?)(?:<\\/\\1>|$)`, 'i');
  const m = tagRe.exec(html);
  if (!m) return { title: '', text: '' };
  const openTag = m[0].slice(0, m[0].indexOf('>') + 1);
  const titleAttr = /\btitle="([^"]*)"/i.exec(openTag);
  const inner = stripTags(m[2]);
  return { title: titleAttr ? decodeEntities(titleAttr[1]).trim() : '', text: inner };
}

function extractProvider(html) {
  const imgRe = /<img\b[^>]*class="[^"]*\bwatch-link\b[^"]*"[^>]*>/i;
  const img = imgRe.exec(html);
  const tag = img ? img[0] : html;
  const alt = /\balt="([^"]*)"/i.exec(tag);
  if (alt && alt[1].trim()) return alt[1].trim();
  const src = /\/storage\/providers\/([a-z0-9]+)\.svg/i.exec(tag);
  if (src) return src[1].toUpperCase();
  return '';
}

function extractRowLanguages(html) {
  const langs = [];
  const re = /svg-flag-([a-z]+)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const label = FLAG_LABELS[m[1].toLowerCase()] || (m[1].charAt(0).toUpperCase() + m[1].slice(1));
    if (!langs.includes(label)) langs.push(label);
  }
  return langs;
}

// One tr.episode-row → episode object | null
export function parseEpisodeRow(rowHtml, { slug, fallbackSeason = 1 } = {}) {
  const row = String(rowHtml || '');
  if (!row) return null;

  const numMatch = extractTaggedText(row, 'episode-number-cell');
  let episodeNum = parseInt((numMatch.title || numMatch.text).replace(/[^\d]/g, ''), 10);

  const onclick = /\bonclick="([^"]*)"/i.exec(row);
  let epUrl = '';
  let season = Number.isFinite(fallbackSeason) ? fallbackSeason : 1;
  if (onclick) {
    const pathMatch = /window\.location\s*=\s*['"]\/([^'"]+)['"]/i.exec(decodeEntities(onclick[1]));
    if (pathMatch) epUrl = `${SERIENSTREAM_BASE}/${pathMatch[1]}`;
  }
  if (epUrl) {
    const urlSeason = /\/staffel-(\d+)/.exec(epUrl);
    if (urlSeason) season = parseInt(urlSeason[1], 10);
    const urlEpisode = /\/episode-(\d+)/.exec(epUrl);
    if (urlEpisode) episodeNum = parseInt(urlEpisode[1], 10);
  }
  if (!Number.isFinite(episodeNum) && !epUrl) return null;
  if (!Number.isFinite(episodeNum)) episodeNum = 1;

  const ger = extractTaggedText(row, 'episode-title-ger');
  const eng = extractTaggedText(row, 'episode-title-eng');
  const titleDe = (ger.title || ger.text || '').replace(/\u2026+…\s*$/g, '').trim();
  const titleEn = (eng.title || eng.text || '').replace(/\u2026+…\s*$/g, '').trim();
  const languages = extractRowLanguages(row);
  const host = extractProvider(row);

  return {
    episodeId: `staffel-${season}/episode-${episodeNum}`,
    season,
    episodeNum,
    titleDe: titleDe || `Folge ${episodeNum}`,
    titleEn: titleEn || `S${String(season).padStart(2, '0')}E${String(episodeNum).padStart(2, '0')}`,
    url: epUrl || `${SERIENSTREAM_BASE}/serie/${slug}/staffel-${season}/episode-${episodeNum}`,
    language: languages[0] || 'Deutsch',
    languages: languages.length ? languages : ['Deutsch'],
    host,
  };
}

// All tr.episode-row entries of a series/season page, deduplicated by (season, episodeNum).
export function parseEpisodeRows(html, { slug, fallbackSeason = 1 } = {}) {
  const source = String(html || '');
  const parts = source.split(/<tr\b[^>]*class="[^"]*\bepisode-row\b[^"]*"/i);
  const byKey = new Map();
  for (let i = 1; i < parts.length; i++) {
    let chunk = parts[i];
    const end = chunk.indexOf('</tr>');
    if (end >= 0) chunk = chunk.slice(0, end);
    const ep = parseEpisodeRow(chunk, { slug, fallbackSeason });
    if (!ep) continue;
    const key = `${ep.season}/${ep.episodeNum}`;
    if (!byKey.has(key)) byKey.set(key, ep);
  }
  return [...byKey.values()].sort((a, b) => (a.season - b.season) || (a.episodeNum - b.episodeNum));
}

// Episode page → { csrfToken, links: [{ playUrl, provider, language, languageId, linkId }] }
export function parseEpisodePageLinks(html, episodeUrl) {
  const source = String(html || '');
  let csrfToken = '';
  const metaRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRe.exec(source)) !== null) {
    const tag = m[0];
    if (/csrf-token/i.test(tag)) {
      const content = /\bcontent="([^"]*)"/i.exec(tag);
      if (content) { csrfToken = decodeEntities(content[1]); break; }
    }
  }

  const links = [];
  const buttonRe = /<button\b[^>]*>/gi;
  while ((m = buttonRe.exec(source)) !== null) {
    const tag = m[0];
    if (!/\blink-box\b/.test(tag)) continue;
    const attr = (name) => {
      const a = new RegExp(`\\bdata-${name}="([^"]*)"`, 'i').exec(tag);
      return a ? decodeEntities(a[1]) : '';
    };
    const playUrl = attr('play-url');
    if (!playUrl) continue;
    let absolute = playUrl;
    try {
      absolute = new URL(playUrl, episodeUrl || SERIENSTREAM_BASE).href;
    } catch {
      if (playUrl.startsWith('/')) absolute = `${SERIENSTREAM_BASE}${playUrl}`;
    }
    links.push({
      playUrl: absolute,
      provider: attr('provider-name'),
      language: attr('language-label'),
      languageId: attr('language-id'),
      linkId: attr('link-id'),
    });
  }
  return { csrfToken, links };
}

// language: '' | 'auto' → first link; 'deutsch' | 'englisch' → matching label, else first link.
export function selectEpisodeLink(links, language) {
  const list = Array.isArray(links) ? links : [];
  if (list.length === 0) return null;
  const want = String(language || '').trim().toLowerCase();
  if (!want || want === 'auto') return list[0];
  return list.find((l) => String(l?.language || '').trim().toLowerCase() === want) || list[0];
}

// Candidate host links in preference order: the wanted language first (site
// order preserved), then every other link. The batch resolver walks this list
// so a broken host falls through to the next one instead of failing (spec §12.3).
export function rankEpisodeLinks(links, language) {
  const list = (Array.isArray(links) ? links : []).filter(Boolean);
  const want = String(language || '').trim().toLowerCase();
  if (list.length === 0) return [];
  if (!want || want === 'auto') return list;
  const matches = (l) => String(l?.language || '').trim().toLowerCase() === want;
  return [...list.filter(matches), ...list.filter((l) => !matches(l))];
}

function base64ToLatin1(str) {
  const s = String(str || '').replace(/\s+/g, '');
  if (!s || s.length % 4 === 1) return null;
  try {
    return atob(s);
  } catch {
    return null;
  }
}

function base64ToUtf8(str) {
  const bin = base64ToLatin1(str);
  if (bin == null) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

// voe.sx / brittanytotalunder & co. embedded player config (spec §12.3).
export function decodeVoeConfigString(encoded) {
  let s = rot13(String(encoded || ''));
  for (const pair of VOE_PAIRS) s = s.split(pair).join('_');
  s = s.split('_').join('');
  const step1 = base64ToLatin1(s);
  if (step1 == null) return null;
  let step2 = '';
  for (let i = 0; i < step1.length; i++) step2 += String.fromCharCode(step1.charCodeAt(i) - 3);
  const step3 = step2.split('').reverse().join('');
  const decoded = base64ToUtf8(step3);
  if (decoded == null) return null;
  try {
    const cfg = JSON.parse(decoded);
    return cfg && typeof cfg === 'object' ? cfg : null;
  } catch {
    return null;
  }
}

function rot13(raw) {
  return String(raw).replace(/[A-Za-z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export function decodeVoePlayerConfig(html) {
  const scripts = String(html || '').match(/<script\b[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const script of scripts) {
    const txt = script.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
    if (!txt.startsWith('[')) continue;
    let arr;
    try {
      arr = JSON.parse(txt);
    } catch {
      continue;
    }
    if (!Array.isArray(arr) || typeof arr[0] !== 'string' || !arr[0]) continue;
    const cfg = decodeVoeConfigString(arr[0]);
    if (cfg && (cfg.source || cfg.fallback || cfg.direct_access_url)) return cfg;
  }
  return null;
}

// One resolution step for a host page (spec §12.3):
//   { kind: 'final', url }                 → media URL reached
//   { kind: 'next', url }                 → follow this URL (absolute)
//   { kind: 'pass_md5', url, token }      → GET url, body is the media base
//   null                                  → nothing recognised
export function extractNextStep(html, baseUrl) {
  const source = String(html || '');
  if (!source) return null;

  const absolutize = (raw) => {
    const url = String(raw || '').replace(/\\\//g, '/').trim();
    if (!url) return '';
    try {
      return new URL(url, baseUrl || SERIENSTREAM_BASE).href;
    } catch {
      return url.startsWith('/') && baseUrl ? `${new URL(baseUrl).origin}${url}` : url;
    }
  };

  // 1. VOE-family player config
  const cfg = decodeVoePlayerConfig(source);
  if (cfg) {
    for (const fb of Array.isArray(cfg.fallback) ? cfg.fallback : []) {
      if (fb && typeof fb.file === 'string' && fb.file) return { kind: 'final', url: absolutize(fb.file) };
    }
    if (typeof cfg.direct_access_url === 'string' && cfg.direct_access_url) {
      return { kind: 'final', url: absolutize(cfg.direct_access_url) };
    }
    if (typeof cfg.source === 'string' && cfg.source) return { kind: 'final', url: absolutize(cfg.source) };
  }

  // 2. Doodstream-family pass_md5 bridge
  const pass = /\$\.get\(\s*['"](\/pass_md5\/[^'"]+)['"]/.exec(source);
  if (pass) {
    const url = absolutize(pass[1]);
    const token = url.split('/').filter(Boolean).pop() || '';
    return { kind: 'pass_md5', url, token };
  }

  // 3. Generic source='…mp4…'
  const srcMatch = /source\s*=\s*['"]([^'"]+\.mp4[^'"]*)['"]/i.exec(source);
  if (srcMatch) return { kind: 'final', url: absolutize(srcMatch[1]) };

  // 4. JS redirect: window.location.href = '…' / location.href = '…' / location.replace('…')
  const jsMatch = /(?:window\.)?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]|(?:window\.)?location\.replace\(\s*['"]([^'"]+)['"]\s*\)/i.exec(source);
  if (jsMatch) {
    const url = absolutize(jsMatch[1] || jsMatch[2] || '');
    if (url) return { kind: 'next', url };
  }

  // 5. Meta refresh: <meta http-equiv="refresh" content="0;url='…'">
  const metaRe = /<meta\b[^>]*http-equiv="refresh"[^>]*>/i;
  const meta = metaRe.exec(source);
  if (meta) {
    const urlMatch = /url\s*=\s*['"]?([^'";>\s]+)['"]?/i.exec(meta[0]);
    if (urlMatch) {
      const url = absolutize(urlMatch[1]);
      if (url) return { kind: 'next', url };
    }
  }

  return null;
}

// Doodstream-family final media URL: base + random suffix + token/expiry query (spec §12.3).
export function buildDoodMediaUrl(base, token, nowMs, rand) {
  const b = String(base || '').trim();
  if (!b) return '';
  let suffix = String(rand ?? '');
  if (!suffix) {
    for (let i = 0; i < 10; i++) {
      suffix += DOOD_ALPHABET.charAt(Math.floor(Math.random() * DOOD_ALPHABET.length));
    }
  }
  const expiry = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const query = `?token=${encodeURIComponent(String(token || ''))}&expiry=${expiry}`;
  return `${b}${suffix}${query}`;
}

export function buildEpisodeFilename({
  seriesName = '',
  season = 1,
  episodeNum = 1,
  titleDe = '',
  titleEn = '',
  useEnglishTitle = false,
} = {}) {
  const rawTitle = String((useEnglishTitle ? titleEn : titleDe) || '').trim();
  const title = rawTitle || `Folge ${episodeNum}`;
  const s = String(season).padStart(2, '0');
  const e = String(episodeNum).padStart(2, '0');
  return sanitizeFilename(`${seriesName} S${s}E${e} ${title}`, 150);
}

// Media stream type from a resolved URL (spec §3.1 signals).
export function streamTypeFromUrl(url) {
  const path = String(url || '').split('?')[0].split('#')[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  if (/\.(mp4|m4v|mkv|webm|mov|flv|avi|ts)$/.test(path)) return 'progressive';
  return 'progressive';
}
// ---- Built-in site plugin drivers (spec §12.3) ----
// discover(ctx)/resolve(episode, selection, ctx) per the §12.1 contract. ctx supplies
// fetchText(url, opts) → { ok, status, url, text, contentType } (HTTP errors resolve with
// ok:false; only network failures reject), plus url/html/title/parseHtml/resolveUrl/log.


function rankLinksByLanguage(links, language) {
  const list = (Array.isArray(links) ? links : []).filter(Boolean);
  const want = normalizeIso639(String(language || ''));
  if (!want || list.length === 0) return list;
  const matches = (l) => normalizeIso639(String(l?.language || '')) === want;
  return [...list.filter(matches), ...list.filter((l) => !matches(l))];
}

async function ssFetch(ctx, url, opts = {}) {
  if (typeof ctx?.fetchText !== 'function') throw new Error('serienstream: network fetch unavailable');
  const res = await ctx.fetchText(url, opts);
  return res || { ok: false, status: 0, url, text: '', contentType: '' };
}

// Catalog discovery: scrape the series/season page (plus every linked season page) and
// expose each episode with a placeholder hoster — the real host links live on the
// episode page and are resolved on demand (spec §12.3).
export async function discoverSerienstreamCatalog(html, ctx = {}) {
  const url = String(ctx?.url || '');
  const parsed = parseSerienstreamPageUrl(url);
  if (!parsed) return null;
  const base = parsed.baseUrl;

  const startHtml = String(html || '');
  let startText = startHtml;
  if (!/episode-row/i.test(startHtml) && url) {
    const res = await ssFetch(ctx, url, { headers: { Referer: `${base}/` }, referrer: `${base}/` });
    if (!res.ok) throw new Error(`serienstream series page HTTP ${res.status}`);
    startText = String(res.text || '');
  }

  const seriesName = parseSeriesName(startText, parsed.slug);
  const episodes = new Map();
  const harvest = (pageHtml, fallbackSeason) => {
    for (const ep of parseEpisodeRows(pageHtml, { slug: parsed.slug, fallbackSeason })) {
      if (!episodes.has(ep.episodeId)) episodes.set(ep.episodeId, ep);
    }
  };
  harvest(startText, parsed.season || 1);

  const seasonLinks = parseSeasonLinks(startText, parsed.slug);
  for (const seasonLink of seasonLinks) {
    try {
      const res = await ssFetch(ctx, seasonLink.url, { headers: { Referer: `${base}/` }, referrer: `${base}/` });
      if (res.ok) harvest(String(res.text || ''), seasonLink.season);
    } catch {
      // keep scraping the remaining seasons
    }
  }

  const bySeason = new Map();
  for (const ep of episodes.values()) {
    if (!bySeason.has(ep.season)) bySeason.set(ep.season, []);
    bySeason.get(ep.season).push({
      id: ep.episodeId,
      season: ep.season,
      episode: ep.episodeNum,
      title: ep.titleDe || ep.titleEn || `Episode ${ep.episodeNum}`,
      url: ep.url,
      languages: Array.isArray(ep.languages) ? ep.languages : [],
      resolutions: [],
      hosters: [{
        id: 'serienstream',
        name: 'SerienStream',
        url: ep.url,
        streamType: 'page',
        language: ep.language || '',
        faviconUrl: '',
      }],
    });
  }

  const seasons = [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNum, eps]) => ({
      season: seasonNum,
      title: `Staffel ${seasonNum}`,
      episodes: eps.sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0)),
    }));

  return { kind: 'series', title: seriesName, seasons };
}

// Resolve one episode: fetch its page, rank host links by the wanted language, and
// walk the host chain (VOE config / dood pass_md5 / redirects) to a direct media URL.
export async function resolveSerienstreamEpisode(episode, selection, ctx = {}) {
  const pageUrl = String(episode?.url || '');
  if (!pageUrl) throw new Error('serienstream: missing episode url');
  const referer = 'https://serienstream.to/';
  const page = await ssFetch(ctx, pageUrl, { headers: { Referer: referer }, referrer: referer });
  if (!page.ok) throw new Error(`serienstream episode page HTTP ${page.status}`);
  const { links } = parseEpisodePageLinks(String(page.text || ''), pageUrl);
  const candidates = rankLinksByLanguage(links, selection?.language || '');
  if (candidates.length === 0) throw new Error('serienstream: no host link on the episode page');

  let lastError = null;
  for (const link of candidates) {
    try {
      const resolved = await ssResolveHostLink(ctx, link, referer);
      return {
        streamUrl: resolved.streamUrl,
        streamType: resolved.streamType,
        headers: { Referer: referer },
        filename: String(selection?.filename || '').trim(),
        language: String(link.language || ''),
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('serienstream: no host link on the episode page');
}

async function ssResolveHostLink(ctx, link, referer) {
  const finish = (videoUrl, videoType) => ({ streamUrl: videoUrl, streamType: videoType });
  let url = String(link?.playUrl || '');
  if (!url) throw new Error('serienstream: host link without url');
  for (let depth = 0; depth <= MAX_RESOLVE_DEPTH; depth++) {
    const res = await ssFetch(ctx, url, { headers: { Referer: referer }, referrer: referer });
    if (!res.ok) throw new Error(`serienstream host HTTP ${res.status}`);
    const finalUrl = String(res.url || url);
    const text = String(res.text || '');
    const contentType = String(res.contentType || '');
    const looksHtml = /text\/html/i.test(contentType)
      || (!contentType && /^\s*(?:<!doctype\s+html|<html)/i.test(text));
    if (!looksHtml) return finish(finalUrl, streamTypeFromUrl(finalUrl));
    const step = extractNextStep(text, finalUrl);
    if (!step) throw new Error('serienstream: could not resolve a media URL from the host page');
    if (step.kind === 'final') return finish(step.url, streamTypeFromUrl(step.url));
    if (step.kind === 'pass_md5') {
      let mediaBase = '';
      for (let attempt = 0; attempt < 2 && !mediaBase; attempt++) {
        const bridge = await ssFetch(ctx, step.url, { headers: { Referer: finalUrl }, referrer: finalUrl });
        const body = String(bridge.text || '').trim();
        if (/^https?:\/\//i.test(body)) mediaBase = body;
        else if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
      }
      if (!mediaBase) throw new Error('serienstream: pass_md5 bridge returned no media url');
      return finish(buildDoodMediaUrl(mediaBase, step.token, Date.now()), 'progressive');
    }
    url = step.url;
  }
  throw new Error('serienstream: redirect chain too deep');
}
