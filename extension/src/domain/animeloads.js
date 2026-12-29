// Anime-Loads (anime-loads.org) series batch scraping domain logic (spec §12.3).
// Pure functions only: HTML text in, structured data out. No browser APIs, no I/O.
// Network access in the plugin drivers below is injected via ctx.fetchText.

import { sanitizeFilename } from './naming.js';
import { extractNextStep, streamTypeFromUrl } from './serienstream.js';

export const ANIMELOADS_HOSTS = Object.freeze(['anime-loads.org', 'www.anime-loads.org']);
export const ANIMELOADS_BASE = 'https://www.anime-loads.org/';
export const ANIMELOADS_CHECK_JS = 'https://check.ddos-guard.net/check.js';

// Language synonyms for ranking download groups by their subtitle/audio flags.
const LANGUAGE_SYNONYMS = Object.freeze({
  de: ['de', 'deutsch', 'german'],
  jp: ['jp', 'ja', 'japanisch', 'japanese', 'jp'],
  en: ['en', 'englisch', 'english'],
  it: ['it', 'italienisch', 'italian'],
  fr: ['fr', 'französisch', 'french'],
  es: ['es', 'spanisch', 'spanish'],
});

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

function base64ToUtf8(str) {
  const s = String(str || '').replace(/\s+/g, '');
  if (!s || s.length % 4 === 1) return null;
  let bin;
  try {
    bin = atob(s);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  try {
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
}

export function isAnimeLoadsUrl(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase();
    return ANIMELOADS_HOSTS.includes(host);
  } catch {
    return false;
  }
}

// { slug, baseUrl } for /media/<slug> series pages, else null.
export function parseAnimeLoadsPageUrl(url) {
  let u;
  try {
    u = new URL(String(url || ''));
  } catch {
    return null;
  }
  if (!ANIMELOADS_HOSTS.includes(u.hostname.toLowerCase())) return null;
  const m = /\/media\/([^/?#]+)/.exec(u.pathname);
  if (!m) return null;
  const slug = decodeURIComponent(m[1]);
  if (!slug) return null;
  return { slug, kind: 'series', baseUrl: `${ANIMELOADS_BASE}media/${slug}` };
}

export function parseSeriesName(html, slug) {
  const source = String(html || '');
  const clean = (raw) =>
    stripTags(raw)
      .replace(/\s*\|\s*Anime-Loads.*$/i, '')
      .replace(/\s*\(\d{4}[^)]*\)\s*$/, '')
      .trim();
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(source);
  if (h1) {
    const text = clean(h1[1]);
    if (text) return text;
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  if (title) {
    const text = clean(title[1]);
    if (text) return text;
  }
  return titleCaseSlug(slug) || 'Series';
}

// Row/cnl pane encoding: base64(JSON ["media", slug, "downloads", group, row|"cnl"]).
export function decodeRowEnc(enc) {
  const json = base64ToUtf8(enc);
  if (json == null) return null;
  let arr;
  try {
    arr = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(arr) || arr.length !== 5) return null;
  const [contentKey, slug, section, group, row] = arr;
  if (typeof contentKey !== 'string' || typeof slug !== 'string' || typeof section !== 'string') return null;
  const groupNum = Number(group);
  let rowNum;
  if (row === 'cnl') rowNum = 'cnl';
  else {
    rowNum = Number(row);
    if (!Number.isInteger(rowNum) || rowNum < 0) return null;
  }
  return {
    contentKey,
    slug,
    section,
    group: Number.isInteger(groupNum) ? groupNum : null,
    row: rowNum,
  };
}

function languageFromFlag(flagHtml, kind) {
  // kind: 'audio' → title="Sprache: X", 'subs' → title="Untertitel: X".
  // The flag code is read from the same <i> tag that carries the title.
  const re = kind === 'audio' ? /title="Sprache:\s*([^"]+)"/i : /title="Untertitel:\s*([^"]+)"/i;
  const m = re.exec(flagHtml);
  const label = m ? decodeEntities(m[1]).trim() : '';
  let code = '';
  if (m) {
    const tagStart = String(flagHtml).lastIndexOf('<i', m.index);
    const tagEnd = String(flagHtml).indexOf('>', m.index);
    if (tagStart >= 0 && tagEnd > tagStart) {
      const cm = /flag-([a-z]{2})\b/i.exec(flagHtml.slice(tagStart, tagEnd + 1));
      if (cm) code = cm[1].toLowerCase();
    }
  }
  return { label, code };
}

// All download groups of a series page:
// [{ group, label, audio, subs, hosters, resolution, type, password, rows: [...] }]
// rows: [{ row, episodeNum, title, enc, hosters }] — row 'cnl' is the Click'n'Load entry.
export function parseDownloadGroups(html) {
  const source = String(html || '');

  // Group panes: <div ... id="download_N" ...> — segments run to the next pane.
  const paneRe = /<div\b[^>]*\bid="download_(\d+)"[^>]*>/g;
  const paneStarts = [];
  let m;
  while ((m = paneRe.exec(source)) !== null) {
    paneStarts.push({ group: parseInt(m[1], 10), at: m.index });
  }
  if (paneStarts.length === 0) return [];

  const groups = new Map();
  for (let i = 0; i < paneStarts.length; i++) {
    const start = paneStarts[i].at;
    const end = i + 1 < paneStarts.length ? paneStarts[i + 1].at : source.length;
    groups.set(paneStarts[i].group, {
      group: paneStarts[i].group,
      label: '',
      audio: { label: '', code: '' },
      subs: { label: '', code: '' },
      hosters: [],
      resolution: '',
      type: '',
      password: '',
      rows: [],
      _segment: source.slice(start, end),
    });
  }

  // Pills (nav): <a href="#download_N" ...>label<br>…flags…</a>
  const pillRe = /<a\b[^>]*\bhref="#download_(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  while ((m = pillRe.exec(source)) !== null) {
    const g = groups.get(parseInt(m[1], 10));
    if (!g) continue;
    const inner = m[2];
    const br = inner.indexOf('<br');
    const labelHtml = br >= 0 ? inner.slice(0, br) : inner;
    g.label = stripTags(labelHtml.replace(/<i\b[^>]*><\/i>/g, ' '));
    g.audio = languageFromFlag(inner, 'audio');
    g.subs = languageFromFlag(inner, 'subs');
  }

  // Per-group segment: metadata + episode rows.
  for (const g of groups.values()) {
    const seg = g._segment;

    const res = /Resolution<\/th>\s*<td[^>]*>\s*([^<]*?)\s*<\/td>/i.exec(seg);
    if (res) g.resolution = decodeEntities(res[1]).trim();
    const typ = /Typ<\/th>\s*<td[^>]*>\s*([^<]*?)\s*<\/td>/i.exec(seg);
    if (typ) g.type = decodeEntities(typ[1]).trim();
    const pw = /class="password"[^>]*>\s*([^<]*?)\s*</i.exec(seg);
    if (pw) g.password = decodeEntities(pw[1]).trim();

    const containerRe = new RegExp(`id="downloads_episodes_${g.group}"[^>]*class="episodes"`);
    const cm = containerRe.exec(seg);
    if (!cm) continue;
    const container = seg.slice(cm.index);

    // Encodings: any div carrying data-enc, keyed by its id.
    const encById = new Map();
    const encRe = /<div\b[^>]*\bdata-enc="([^"]+)"[^>]*>/g;
    while ((m = encRe.exec(container)) !== null) {
      const tag = m[0];
      const idm = /\bid="([^"]+)"/.exec(tag);
      if (idm) encById.set(idm[1], decodeEntities(m[1]));
    }

    // Row anchors: <a href="#downloads_episodes_N_K" data-loop="K" …>…</a>
    const anchorRe = new RegExp(
      `<a\\b[^>]*\\bhref="#downloads_episodes_${g.group}_(cnl|\\d+)"[^>]*>([\\s\\S]*?)</a>`,
      'g',
    );
    const seen = new Set();
    while ((m = anchorRe.exec(container)) !== null) {
      const rowKey = m[1];
      if (seen.has(rowKey)) continue;
      seen.add(rowKey);
      const inner = m[2];
      const hosters = [];
      const hosterRe = /hoster-icon\s+hoster-([a-z0-9]+)/gi;
      let hm;
      while ((hm = hosterRe.exec(inner)) !== null) {
        const h = hm[1].toLowerCase();
        if (h !== 'jdownloader' && !hosters.includes(h)) hosters.push(h);
      }
      const paneId = `downloads_episodes_${g.group}_${rowKey}`;
      const enc = encById.get(paneId) || '';
      if (rowKey === 'cnl') {
        g.rows.push({ row: 'cnl', episodeNum: null, title: "Click'n'Load all episodes", enc, hosters });
        continue;
      }
      const strong = /<strong>\s*(\d+)\s*<\/strong>([\s\S]*?)<\/span>/i.exec(inner);
      const episodeNum = strong ? parseInt(strong[1], 10) : null;
      const title = strong ? stripTags(strong[2]) : stripTags(inner.replace(/<div[\s\S]*$/, ''));
      if (!Number.isFinite(episodeNum) && !enc) continue;
      g.rows.push({
        row: parseInt(rowKey, 10),
        episodeNum: Number.isFinite(episodeNum) ? episodeNum : null,
        title: title || (Number.isFinite(episodeNum) ? `Episode ${episodeNum}` : ''),
        enc,
        hosters,
      });
    }
    g.rows.sort((a, b) => {
      if (a.row === 'cnl') return -1;
      if (b.row === 'cnl') return 1;
      return a.row - b.row;
    });
  }

  return [...groups.values()]
    .sort((a, b) => a.group - b.group)
    .map(({ _segment, ...g }) => g)
    .filter((g) => g.rows.length > 0);
}

function canonicalLanguageKey(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  for (const [key, syns] of Object.entries(LANGUAGE_SYNONYMS)) {
    if (key === s || syns.includes(s)) return key;
  }
  return s;
}

function languageMatches(candidate, want) {
  const key = canonicalLanguageKey(want);
  if (!key) return false;
  const syn = LANGUAGE_SYNONYMS[key] || [key];
  const code = String(candidate?.code || '').trim().toLowerCase();
  const label = String(candidate?.label || '').trim().toLowerCase();
  return syn.includes(code) || syn.some((s) => label === s || label.includes(s));
}

// Every row carrying the given episode number across all groups, preferred
// subtitle language first, site order otherwise (spec §12.3).
export function rankEpisodeRows(groups, { episodeNum = null, preferSubs = '' } = {}) {
  const out = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    for (const r of Array.isArray(g?.rows) ? g.rows : []) {
      if (r?.row === 'cnl') continue;
      if (episodeNum != null && r.episodeNum !== episodeNum) continue;
      out.push({
        ...r,
        group: g.group,
        groupLabel: g.label || '',
        audio: g.audio || { label: '', code: '' },
        subs: g.subs || { label: '', code: '' },
        resolution: g.resolution || '',
        type: g.type || '',
        password: g.password || '',
      });
    }
  }
  const want = String(preferSubs || '').trim().toLowerCase();
  if (!want) return out;
  const matches = (c) => languageMatches(c.subs, want) || languageMatches(c.audio, want);
  return [...out.filter(matches), ...out.filter((c) => !matches(c))];
}

export function buildEpisodeFilename({ seriesName = '', episodeNum = 1, title = '' } = {}) {
  const n = String(episodeNum).padStart(4, '0');
  const rawTitle = String(title || '').trim();
  const base = rawTitle ? `${seriesName} ${n} ${rawTitle}` : `${seriesName} ${n}`;
  return sanitizeFilename(base, 150);
}

// ---- Built-in site plugin drivers (spec §12.3) ----
// discover(ctx)/resolve(episode, selection, ctx) per the §12.1 contract. ctx supplies
// fetchText(url, opts) → { ok, status, url, text, contentType } (HTTP errors resolve with
// ok:false; only network failures reject), plus url/html/title/parseHtml/resolveUrl/log.

export const ANIMELOADS_MAX_CAPTCHA_ROUNDS = 8;
const ANIMELOADS_RAND_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function alRand6() {
  let s = '';
  for (let i = 0; i < 6; i++) {
    s += ANIMELOADS_RAND_ALPHABET.charAt(Math.floor(Math.random() * ANIMELOADS_RAND_ALPHABET.length));
  }
  return s;
}

function alFormBody(obj) {
  return Object.entries(obj || {})
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v ?? ''))}`)
    .join('&');
}

function isDdosGuardChallenge(res) {
  return Number(res?.status) === 403 && /ddos-guard/i.test(String(res?.text || '').slice(0, 800));
}

// DDoS-Guard v1 JS challenge without JS: read the per-session id from check.js, hit the
// id image endpoint on the target origin, acknowledge cross-origin, then retry (verified
// live against anime-loads.org; the cookies set by the 403 response carry the session).
async function alDdosGuardDance(ctx, url) {
  let origin = '';
  try {
    origin = new URL(String(url)).origin;
  } catch {
    return false;
  }
  const chk = await ctx.fetchText(ANIMELOADS_CHECK_JS).catch(() => null);
  const m = /\/id\/([A-Za-z0-9_-]+)/.exec(String(chk?.text || ''));
  if (!m) return false;
  const rid = m[1];
  await ctx.fetchText(`${origin}/.well-known/ddos-guard/id/${rid}`).catch(() => null);
  await ctx.fetchText(`https://check.ddos-guard.net/set/id/${rid}`).catch(() => null);
  return true;
}

async function alFetch(ctx, url, opts = {}) {
  const res = await ctx.fetchText(url, opts);
  const safe = res || { ok: false, status: 0, url, text: '', contentType: '' };
  if (!safe.ok && isDdosGuardChallenge(safe)) {
    await alDdosGuardDance(ctx, url);
    const retry = await ctx.fetchText(url, opts);
    return retry || safe;
  }
  return safe;
}

// Image-captcha protocol (verified live): rT:1 → five icon hashes; rT:2 with pC=<hash> →
// '1' for the correct icon (empty otherwise, and the row regenerates); then ajax/captcha
// with the winning hash returns { code:'success', content, reflink }. No vision needed —
// the five candidates are tried as an oracle.
async function alSolveCaptcha(ctx, enc, refererUrl, { maxRounds = ANIMELOADS_MAX_CAPTCHA_ROUNDS } = {}) {
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'X-Requested-With': 'XMLHttpRequest',
    ...(refererUrl ? { Referer: refererUrl } : {}),
  };
  let lastError = '';
  for (let round = 0; round < maxRounds; round++) {
    const cid = `sc${Date.now().toString(36)}${round}`;
    const r1 = await alFetch(ctx, `${ANIMELOADS_BASE}files/captcha`, {
      method: 'POST', headers, referrer: refererUrl, body: alFormBody({ cID: cid, rT: '1' }),
    });
    if (!r1.ok) {
      lastError = `rT:1 HTTP ${r1.status}`;
      continue;
    }
    let hashes;
    try {
      hashes = JSON.parse(r1.text);
    } catch {
      lastError = 'bad rT:1 response';
      continue;
    }
    if (!Array.isArray(hashes) || hashes.length === 0) {
      lastError = 'no hashes';
      continue;
    }
    for (const h of hashes) {
      const r2 = await alFetch(ctx, `${ANIMELOADS_BASE}files/captcha`, {
        method: 'POST', headers, referrer: refererUrl, body: alFormBody({ cID: cid, pC: h, rT: '2' }),
      });
      if (!r2.ok || String(r2.text || '').trim() !== '1') continue;
      const r3 = await alFetch(ctx, `${ANIMELOADS_BASE}ajax/captcha`, {
        method: 'POST', headers, referrer: refererUrl,
        body: alFormBody({ enc, response: 'captcha', 'captcha-idhf': cid, 'captcha-hf': h }),
      });
      if (!r3.ok) {
        lastError = `ajax/captcha HTTP ${r3.status}`;
        continue;
      }
      let j;
      try {
        j = JSON.parse(r3.text);
      } catch {
        lastError = 'bad ajax/captcha response';
        continue;
      }
      if (j && j.code === 'success') return j;
      lastError = String(j?.message || j?.code || 'captcha rejected');
    }
  }
  throw new Error(`anime-loads captcha not solved${lastError ? ` (${lastError})` : ''}`);
}

function alPickContentEntry(content, wantedHosters) {
  const entries = content && typeof content === 'object'
    ? Object.values(content).filter((v) => v && typeof v === 'object')
    : [];
  if (entries.length === 0) return null;
  const wanted = (Array.isArray(wantedHosters) ? wantedHosters : []).map(String);
  if (wanted.length > 0) {
    const byHoster = entries.find((v) => wanted.includes(String(v.hoster || '')));
    if (byHoster) return byHoster;
  }
  return entries[0];
}

async function alFollowLeaveChain(ctx, linkToken, refererUrl, depth = 0) {
  const rnd = alRand6();
  const leaveUrl = `${ANIMELOADS_BASE}leave/${encodeURIComponent(String(linkToken || ''))}?rnd=${rnd}`;
  const res = await alFetch(ctx, leaveUrl, {
    headers: refererUrl ? { Referer: refererUrl } : {},
    ...(refererUrl ? { referrer: refererUrl } : {}),
  });
  if (!res.ok) throw new Error(`anime-loads leave HTTP ${res.status}`);
  const finalUrl = String(res.url || leaveUrl);
  const text = String(res.text || '');
  const contentType = String(res.contentType || '');
  const looksHtml = /text\/html/i.test(contentType)
    || (!contentType && /^\s*(?:<!doctype\s+html|<html)/i.test(text));
  if (!looksHtml) {
    return { streamUrl: finalUrl, streamType: streamTypeFromUrl(finalUrl) };
  }
  const step = extractNextStep(text, finalUrl);
  if (step && step.kind === 'final') {
    return { streamUrl: step.url, streamType: streamTypeFromUrl(step.url) };
  }
  if (step && step.kind === 'next' && depth < 3) {
    return alFollowLeaveChain(ctx, step.url, refererUrl, depth + 1);
  }
  // Unresolved host page (e.g. file-host download page): hand it to the passive detector.
  return { pageUrl: finalUrl };
}

// Catalog discovery: every download group becomes one hoster choice per episode row;
// rows merge by episode number across groups (spec §12.3).
export function discoverAnimeLoadsCatalog(html, ctx = {}) {
  const source = String(html || '');
  const url = String(ctx?.url || '');
  const parsed = parseAnimeLoadsPageUrl(url);
  const seriesUrl = parsed?.baseUrl || url || ANIMELOADS_BASE;
  const title = parseSeriesName(source, parsed?.slug || url);
  const groups = parseDownloadGroups(source);

  const resolutionOf = (g) => {
    const m = /x(\d{3,4})\b/.exec(String(g.resolution || ''));
    if (m) return `${parseInt(m[1], 10)}p`;
    const lm = /\b(2160|1440|1080|720|480)p\b/i.exec(String(g.label || ''));
    if (lm) return `${lm[1]}p`;
    if (/\bsd\b/i.test(String(g.label || ''))) return '480p';
    return '';
  };
  const hosterNameOf = (g) => {
    const label = String(g.label || '').trim();
    const stripped = label.replace(/^Episode\s+[\d\s-]+\s*/i, '').trim();
    return stripped || label || `Group ${g.group}`;
  };

  const byEpisode = new Map();
  for (const g of groups) {
    const res = resolutionOf(g);
    const lang = g.subs?.code || g.audio?.code || '';
    for (const r of g.rows) {
      if (r.row === 'cnl' || r.episodeNum == null || !r.enc) continue;
      let ep = byEpisode.get(r.episodeNum);
      if (!ep) {
        ep = { episodeNum: r.episodeNum, title: r.title || '', hosters: [] };
        byEpisode.set(r.episodeNum, ep);
      }
      if (!ep.title && r.title) ep.title = r.title;
      ep.hosters.push({
        id: `group-${g.group}`,
        name: hosterNameOf(g),
        url: seriesUrl,
        streamType: 'page',
        language: lang,
        resolution: res,
        meta: {
          enc: r.enc,
          group: g.group,
          row: r.row,
          hosterIds: Array.isArray(r.hosters) ? r.hosters : [],
          groupLabel: g.label || '',
          audio: g.audio || { label: '', code: '' },
          subs: g.subs || { label: '', code: '' },
          password: g.password || '',
          type: g.type || '',
        },
      });
    }
  }

  const episodes = [...byEpisode.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, ep]) => {
      const languages = [];
      const resolutions = [];
      for (const h of ep.hosters) {
        if (h.language && !languages.includes(h.language)) languages.push(h.language);
        if (h.resolution && !resolutions.includes(h.resolution)) resolutions.push(h.resolution);
      }
      return {
        id: `al-e${String(num).padStart(4, '0')}`,
        season: 1,
        episode: num,
        title: ep.title || `Episode ${num}`,
        url: seriesUrl,
        languages,
        resolutions,
        hosters: ep.hosters,
      };
    });

  return {
    kind: 'series',
    title,
    seasons: episodes.length > 0 ? [{ season: 1, title: 'Episodes', episodes }] : [],
  };
}

// Resolve: solve the row captcha, pick the content entry, follow leave/<token> to a
// direct media URL (spec §12.3).
export async function resolveAnimeLoadsEpisode(episode, selection, ctx = {}) {
  const hoster = selection?.hoster || (Array.isArray(episode?.hosters) ? episode.hosters[0] : null) || null;
  const enc = String(hoster?.meta?.enc || '');
  const refererUrl = String(episode?.url || ctx?.url || ANIMELOADS_BASE);
  if (!enc) throw new Error('anime-loads: missing row encoding — rescan the page');

  const result = await alSolveCaptcha(ctx, enc, refererUrl);
  const entry = alPickContentEntry(result.content, hoster?.meta?.hosterIds);
  if (!entry) throw new Error('anime-loads: no download links for this episode');
  const links = (Array.isArray(entry.links) ? entry.links : []).filter((l) => l && l.link);
  if (links.length === 0) throw new Error('anime-loads: entry has no links');
  const link = links.find((l) => l.part == null) || links[0];

  const resolved = await alFollowLeaveChain(ctx, link.link, refererUrl);
  return {
    streamUrl: resolved.streamUrl || '',
    streamType: resolved.streamType || '',
    pageUrl: resolved.pageUrl || refererUrl,
    headers: { Referer: refererUrl },
    filename: String(selection?.filename || '').trim(),
  };
}