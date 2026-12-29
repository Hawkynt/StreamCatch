// Pure domain user site plugin contract, catalog normalization, preference ranking,
// and built-in Schema.org JSON-LD catalog discovery (spec §12). Zero browser/DOM imports.

import { normalizeIso639 } from './languages.js';
import { classifyStream } from './streams.js';

export const BUILTIN_JSONLD_PLUGIN_META = Object.freeze({
  id: 'builtin-jsonld',
  name: 'Schema.org JSON-LD (Built-in)',
  version: '1.0.0',
  description: 'Discovers TVSeries, TVSeason, TVEpisode, Movie, VideoObject, and ItemList JSON-LD metadata on any webpage.',
  matches: ['*://*/*'],
  builtin: true,
  enabled: true,
});

export const BUILTIN_SERIENSTREAM_PLUGIN_META = Object.freeze({
  id: 'builtin-serienstream',
  name: 'SerienStream (Built-in)',
  version: '1.0.0',
  description: 'Discovers SerienStream series catalogs: seasons, episodes, and host links resolved through the VOE/Dood chain.',
  matches: ['*://*.serienstream.to/*'],
  builtin: true,
  enabled: true,
});

export const BUILTIN_ANIMELOADS_PLUGIN_META = Object.freeze({
  id: 'builtin-animeloads',
  name: 'Anime-Loads (Built-in)',
  version: '1.0.0',
  description: 'Discovers Anime-Loads download groups: episodes per release group behind the DDoS-Guard and image-captcha gated host links.',
  matches: ['*://*.anime-loads.org/*'],
  builtin: true,
  enabled: true,
});

export const BUILTIN_PLUGINS = Object.freeze([
  BUILTIN_SERIENSTREAM_PLUGIN_META,
  BUILTIN_ANIMELOADS_PLUGIN_META,
  BUILTIN_JSONLD_PLUGIN_META,
]);

export const CATALOG_CRITERIA = Object.freeze(['language', 'resolution', 'hoster']);

export const DEFAULT_CATALOG_PREFERENCES = Object.freeze({
  priorityOrder: ['language', 'resolution', 'hoster'],
  preferredLanguages: ['deu', 'eng'],
  preferredResolutions: ['1080p', '2160p', '720p', '480p'],
  preferredHosters: [],
  comboRules: [],
});

export const PLUGIN_STARTER_TEMPLATE = `// StreamCatch Site Plugin (v1)
// Export a provider object with id, name, matches, discover(ctx), and optional resolve(episode, selection, ctx).
export default {
  id: 'example-catalog',
  name: 'Example Media Catalog',
  version: '1.0.0',
  description: 'Extracts seasons, episodes, hosters, resolutions, and languages from example.org pages.',
  matches: ['*://*.example.org/*', '*://example.org/*'],

  async discover(ctx) {
    const doc = ctx.parseHtml(ctx.html);
    const title = doc.querySelector('h1')?.textContent?.trim() || ctx.title || 'Untitled';
    const posterUrl = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || '';

    // Parse episode rows from the page DOM (or fetch extra season pages via await ctx.fetchText(url))
    const episodes = [...doc.querySelectorAll('[data-episode]')].map((el, idx) => {
      const season = parseInt(el.getAttribute('data-season') || '1', 10) || 1;
      const episode = parseInt(el.getAttribute('data-episode') || String(idx + 1), 10) || (idx + 1);
      const epTitle = el.getAttribute('data-title') || el.textContent?.trim() || \`Episode \${episode}\`;
      const href = el.getAttribute('href') || el.querySelector('a')?.getAttribute('href') || '';
      const streamUrl = el.getAttribute('data-stream') || '';
      return {
        id: \`s\${season}e\${episode}\`,
        season,
        episode,
        title: epTitle,
        url: href ? ctx.resolveUrl(href) : ctx.url,
        languages: ['deu', 'eng'],
        resolutions: ['1080p', '720p'],
        hosters: streamUrl
          ? [{ name: 'Primary HLS', url: ctx.resolveUrl(streamUrl), streamType: 'hls', language: 'deu', resolution: '1080p' }]
          : [{ name: 'Watch Page', url: href ? ctx.resolveUrl(href) : ctx.url, streamType: 'page', language: 'deu', resolution: '1080p' }],
      };
    });

    return {
      kind: episodes.length > 1 ? 'series' : 'movie',
      title,
      posterUrl: posterUrl ? ctx.resolveUrl(posterUrl) : '',
      seasons: [{ season: 1, title: 'Season 1', episodes }],
    };
  },

  async resolve(episode, selection, ctx) {
    const hoster = selection.hoster || episode.hosters?.[0];
    const targetUrl = hoster?.url || episode.url;
    if (hoster?.streamType === 'page') {
      return { pageUrl: targetUrl, filename: selection.filename };
    }
    return {
      streamUrl: targetUrl,
      streamType: hoster?.streamType || '',
      headers: hoster?.headers || { Referer: episode.url || ctx.url },
      filename: selection.filename,
    };
  },
};
`;

const SAFE_PROTOCOLS = new Set(['http:', 'https:']);

export function safeResolveHttpUrl(raw, baseUrl = '') {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    return SAFE_PROTOCOLS.has(u.protocol) ? u.toString() : '';
  } catch {
    return '';
  }
}

export function slugifyPluginId(name) {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || 'user-plugin';
}

function unquoteJsString(raw) {
  if (!raw) return '';
  return raw.replace(/\\(['"\\])/g, '$1').trim();
}

function extractStringField(code, key) {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(?:'((?:\\\\.|[^'\\\\])*)'|"((?:\\\\.|[^"\\\\])*)")`, 'm');
  const m = code.match(re);
  if (!m) return '';
  return unquoteJsString(m[1] ?? m[2] ?? '');
}

function extractMatchesArray(code) {
  const m = code.match(/(?:^|[,\{\s])matches\s*:\s*\[([\s\S]*?)\]/m);
  if (!m) return [];
  const out = [];
  const strRe = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
  let sm;
  while ((sm = strRe.exec(m[1])) !== null) {
    const val = unquoteJsString(sm[1] ?? sm[2] ?? '');
    if (val) out.push(val);
  }
  return out;
}

function extractCommentTags(code) {
  const tags = { id: '', name: '', version: '', description: '', matches: [] };
  const re = /^\s*\/\/\s*@(id|name|version|description|match)\s+(.+)$/gm;
  let m;
  while ((m = re.exec(code)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (!val) continue;
    if (key === 'match') tags.matches.push(val);
    else if (!tags[key]) tags[key] = val;
  }
  return tags;
}

export function extractPluginMetadata(code) {
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, error: 'Plugin source code is empty.' };
  }
  const src = code.trim();
  const ctags = extractCommentTags(src);
  const name = extractStringField(src, 'name') || ctags.name;
  const id = slugifyPluginId(extractStringField(src, 'id') || ctags.id || name);
  const version = extractStringField(src, 'version') || ctags.version || '1.0.0';
  const description = extractStringField(src, 'description') || ctags.description || '';
  const arrMatches = extractMatchesArray(src);
  const matches = [...new Set([...arrMatches, ...ctags.matches].map((s) => s.trim()).filter(Boolean))];

  const hasDiscover = /\b(?:async\s+)?discover\s*\(/.test(src)
    || /\bdiscover\s*:\s*(?:async\s+)?(?:function\b|\()/.test(src);
  const hasResolve = /\b(?:async\s+)?resolve\s*\(/.test(src)
    || /\bresolve\s*:\s*(?:async\s+)?(?:function\b|\()/.test(src);

  if (!hasDiscover) {
    return {
      ok: false,
      error: 'Plugin must define a discover(ctx) function returning catalog items.',
      id,
      name,
      version,
      description,
      matches,
      hasDiscover: false,
      hasResolve,
    };
  }
  if (!name) {
    return {
      ok: false,
      error: 'Plugin must declare a name (e.g. name: "My Site" or // @name My Site).',
      id,
      name: '',
      version,
      description,
      matches,
      hasDiscover,
      hasResolve,
    };
  }
  if (matches.length === 0) {
    return {
      ok: false,
      error: 'Plugin must declare at least one URL match pattern (e.g. matches: ["*://*.example.org/*"]).',
      id,
      name,
      version,
      description,
      matches: [],
      hasDiscover,
      hasResolve,
    };
  }

  return {
    ok: true,
    id,
    name,
    version,
    description,
    matches,
    hasDiscover,
    hasResolve,
  };
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchUrlPattern(url, pattern) {
  if (typeof url !== 'string' || typeof pattern !== 'string') return false;
  const pat = pattern.trim();
  if (!pat) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!SAFE_PROTOCOLS.has(parsed.protocol)) return false;

  // Explicit /regex/flags pattern
  const rxMatch = pat.match(/^\/(.+)\/([gimsuy]*)$/);
  if (rxMatch) {
    try {
      const flags = rxMatch[2].replace(/[gy]/g, '');
      return new RegExp(rxMatch[1], flags).test(url);
    } catch {
      return false;
    }
  }

  if (pat === '<all_urls>' || pat === '*://*/*' || pat === '*') return true;

  // Full scheme://host/path match pattern
  const mp = pat.match(/^(\*|https?):\/\/([^/]+)(\/.*)?$/i);
  if (mp) {
    const scheme = mp[1].toLowerCase();
    const hostPat = mp[2].toLowerCase();
    const pathPat = mp[3] || '/*';
    if (scheme !== '*' && parsed.protocol !== `${scheme}:`) return false;

    const host = parsed.hostname.toLowerCase();
    let hostOk = false;
    if (hostPat === '*') {
      hostOk = true;
    } else if (hostPat.startsWith('*.')) {
      const base = hostPat.slice(2);
      hostOk = host === base || host.endsWith(`.${base}`);
    } else {
      hostOk = host === hostPat || host === `www.${hostPat}` || `www.${host}` === hostPat;
    }
    if (!hostOk) return false;

    const pathAndQuery = `${parsed.pathname}${parsed.search}`;
    const pathRe = new RegExp(`^${pathPat.split('*').map(escapeRegex).join('.*')}$`, 'i');
    return pathRe.test(pathAndQuery) || pathRe.test(parsed.pathname);
  }

  // Hostname or wildcard host pattern (*.example.org or example.org)
  const host = parsed.hostname.toLowerCase();
  const cleanHostPat = pat.toLowerCase().replace(/^www\./, '');
  if (cleanHostPat.startsWith('*.')) {
    const base = cleanHostPat.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return host === cleanHostPat || host === `www.${cleanHostPat}`;
}

export function findMatchingPlugins(url, userPlugins = [], { includeDisabled = false, includeBuiltin = true } = {}) {
  const out = [];
  const list = Array.isArray(userPlugins) ? userPlugins : [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    if (!includeDisabled && p.enabled === false) continue;
    const patterns = Array.isArray(p.matches) ? p.matches : [];
    if (patterns.some((pat) => matchUrlPattern(url, pat))) {
      out.push(p);
    }
  }
  if (includeBuiltin) {
    for (const b of BUILTIN_PLUGINS) {
      const patterns = Array.isArray(b.matches) ? b.matches : [];
      if (patterns.some((pat) => matchUrlPattern(url, pat))) out.push({ ...b });
    }
  }
  return out;
}

function normalizeResolutionLabel(raw) {
  if (raw == null) return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return `${Math.round(raw)}p`;
  const s = String(raw).trim().toLowerCase();
  if (!s) return '';
  if (s === '4k' || s === 'uhd') return '2160p';
  if (s === 'fhd') return '1080p';
  if (s === 'hd') return '720p';
  if (s === 'sd') return '480p';
  const m = s.match(/(\d{3,4})\s*p?/);
  if (m) return `${m[1]}p`;
  return String(raw).trim();
}

function resolutionHeight(label) {
  const m = String(label || '').match(/(\d{3,4})/);
  return m ? parseInt(m[1], 10) : 0;
}

function inferStreamType(url, explicitType = '') {
  const t = String(explicitType || '').trim().toLowerCase();
  if (['hls', 'dash', 'progressive', 'audio', 'subtitle', 'page'].includes(t)) return t;
  if (!url) return 'page';
  const cls = classifyStream(url);
  if (cls && cls.streamType) return cls.streamType;
  return 'page';
}

function formatEpisodeCode(season, episode) {
  if (season != null && episode != null) {
    return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  }
  if (episode != null) return `E${String(episode).padStart(2, '0')}`;
  return '';
}

function parseIsoDurationSeconds(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.round(raw);
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const m = s.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return 0;
  const h = parseInt(m[1] || '0', 10);
  const min = parseInt(m[2] || '0', 10);
  const sec = Math.round(parseFloat(m[3] || '0'));
  return h * 3600 + min * 60 + sec;
}

function normalizeEpisode(raw, seasonNum, idx, baseUrl) {
  if (!raw || typeof raw !== 'object') return null;
  const epNum = raw.episode != null && Number.isFinite(Number(raw.episode))
    ? Math.max(0, Math.floor(Number(raw.episode)))
    : (seasonNum != null ? idx + 1 : null);
  const sNum = raw.season != null && Number.isFinite(Number(raw.season))
    ? Math.max(0, Math.floor(Number(raw.season)))
    : seasonNum;
  const url = safeResolveHttpUrl(raw.url || '', baseUrl);
  const title = String(raw.title || raw.name || (epNum != null ? `Episode ${epNum}` : `Item ${idx + 1}`)).trim();
  const id = String(raw.id || `${sNum != null ? `s${sNum}` : 'i'}e${epNum != null ? epNum : idx + 1}_${idx}`).trim();

  const langSet = new Set();
  const resSet = new Set();
  const addLang = (l) => {
    const code = normalizeIso639(l);
    if (code) langSet.add(code);
  };
  const addRes = (r) => {
    const norm = normalizeResolutionLabel(r);
    if (norm) resSet.add(norm);
  };

  if (Array.isArray(raw.languages)) raw.languages.forEach(addLang);
  if (raw.language) addLang(raw.language);
  if (Array.isArray(raw.resolutions)) raw.resolutions.forEach(addRes);
  if (raw.resolution) addRes(raw.resolution);

  const rawHosters = Array.isArray(raw.hosters) ? raw.hosters : [];
  const hosters = [];
  rawHosters.forEach((h, hIdx) => {
    if (!h || typeof h !== 'object') return;
    const hUrl = safeResolveHttpUrl(h.url || h.streamUrl || '', baseUrl) || url;
    const hLang = normalizeIso639(h.language || '');
    const hRes = normalizeResolutionLabel(h.resolution || h.height || '');
    if (hLang) langSet.add(hLang);
    if (hRes) resSet.add(hRes);
    const hName = String(h.name || h.host || `Source ${hIdx + 1}`).trim();
    const hFavicon = safeResolveHttpUrl(h.faviconUrl || h.icon || '', baseUrl);
    let hHost = String(h.host || '').trim().toLowerCase();
    if (!hHost && hUrl) {
      try { hHost = new URL(hUrl).hostname.toLowerCase(); } catch { hHost = ''; }
    }
    const headers = (h.headers && typeof h.headers === 'object' && !Array.isArray(h.headers))
      ? Object.fromEntries(Object.entries(h.headers).filter(([k, v]) => typeof k === 'string' && typeof v === 'string'))
      : {};
    hosters.push({
      id: String(h.id || `h${hIdx + 1}_${hName.toLowerCase().replace(/[^a-z0-9]+/g, '')}`),
      name: hName,
      url: hUrl,
      host: hHost,
      faviconUrl: hFavicon,
      streamType: inferStreamType(hUrl, h.streamType || h.type),
      language: hLang,
      resolution: hRes,
      headers,
      ...(h.meta && typeof h.meta === 'object' ? { meta: h.meta } : {}),
    });
  });

  if (hosters.length === 0 && url) {
    hosters.push({
      id: 'default',
      name: inferStreamType(url) === 'page' ? 'Watch Page' : 'Direct Stream',
      url,
      streamType: inferStreamType(url, raw.streamType || raw.type),
      language: [...langSet][0] || '',
      resolution: [...resSet][0] || '',
      headers: {},
    });
  }

  const resolutions = [...resSet].sort((a, b) => resolutionHeight(b) - resolutionHeight(a));
  const languages = [...langSet];

  return {
    id,
    season: sNum,
    episode: epNum,
    code: formatEpisodeCode(sNum, epNum),
    title,
    url,
    year: raw.year != null && Number.isFinite(Number(raw.year)) ? parseInt(String(raw.year), 10) : null,
    durationSeconds: parseIsoDurationSeconds(raw.durationSeconds ?? raw.duration),
    posterUrl: safeResolveHttpUrl(raw.posterUrl || raw.image || '', baseUrl),
    languages,
    resolutions,
    hosters,
  };
}

export function normalizeCatalog(raw, { fallbackTitle = '', baseUrl = '' } = {}) {
  if (!raw || typeof raw !== 'object') {
    return {
      kind: 'playlist',
      title: fallbackTitle || 'Untitled',
      year: null,
      posterUrl: '',
      seasons: [],
      totalEpisodes: 0,
      allLanguages: [],
      allResolutions: [],
      allHosters: [],
    };
  }

  const rawKind = String(raw.kind || '').toLowerCase();
  let kind = ['series', 'movie', 'playlist'].includes(rawKind) ? rawKind : '';
  const title = String(raw.title || raw.name || fallbackTitle || 'Untitled').trim();
  const year = raw.year != null && /^\d{4}/.test(String(raw.year)) ? parseInt(String(raw.year).slice(0, 4), 10) : null;
  const posterUrl = safeResolveHttpUrl(raw.posterUrl || raw.image || '', baseUrl);

  const seasons = [];
  if (Array.isArray(raw.seasons) && raw.seasons.length > 0) {
    if (!kind) kind = 'series';
    raw.seasons.forEach((s, sIdx) => {
      if (!s || typeof s !== 'object') return;
      const sNum = s.season != null && Number.isFinite(Number(s.season))
        ? Math.max(0, Math.floor(Number(s.season)))
        : (sIdx + 1);
      const rawEps = Array.isArray(s.episodes) ? s.episodes : (Array.isArray(s.items) ? s.items : []);
      const episodes = rawEps
        .map((ep, eIdx) => normalizeEpisode(ep, sNum, eIdx, baseUrl))
        .filter(Boolean)
        .sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
      if (episodes.length > 0) {
        seasons.push({
          season: sNum,
          title: String(s.title || s.name || `Season ${sNum}`).trim(),
          episodes,
        });
      }
    });
    seasons.sort((a, b) => a.season - b.season);
  } else {
    const flat = Array.isArray(raw.episodes)
      ? raw.episodes
      : (Array.isArray(raw.items) ? raw.items : (raw.url || raw.hosters ? [raw] : []));
    const bySeason = new Map();
    flat.forEach((ep, idx) => {
      const sNum = ep?.season != null && Number.isFinite(Number(ep.season)) ? Math.floor(Number(ep.season)) : null;
      const norm = normalizeEpisode(ep, sNum, idx, baseUrl);
      if (!norm) return;
      const key = norm.season != null ? norm.season : 0;
      if (!bySeason.has(key)) bySeason.set(key, []);
      bySeason.get(key).push(norm);
    });
    for (const [sKey, eps] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
      eps.sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
      seasons.push({
        season: sKey,
        title: sKey > 0 ? `Season ${sKey}` : (kind === 'movie' ? 'Movie' : 'Items'),
        episodes: eps,
      });
    }
    if (!kind) {
      kind = seasons.some((s) => s.season > 0) ? 'series' : (flat.length === 1 ? 'movie' : 'playlist');
    }
  }

  const allLangs = new Set();
  const allRes = new Set();
  const allHosters = new Set();
  const hosterMetaMap = new Map();
  let totalEpisodes = 0;
  for (const s of seasons) {
    totalEpisodes += s.episodes.length;
    for (const ep of s.episodes) {
      ep.languages.forEach((l) => allLangs.add(l));
      ep.resolutions.forEach((r) => allRes.add(r));
      ep.hosters.forEach((h) => {
        allHosters.add(h.name);
        if (!hosterMetaMap.has(h.name) || (!hosterMetaMap.get(h.name).faviconUrl && h.faviconUrl)) {
          hosterMetaMap.set(h.name, {
            name: h.name,
            host: h.host || '',
            url: h.url || '',
            faviconUrl: h.faviconUrl || '',
          });
        }
      });
    }
  }

  return {
    kind,
    title,
    year,
    posterUrl,
    seasons,
    totalEpisodes,
    allLanguages: [...allLangs],
    allResolutions: [...allRes].sort((a, b) => resolutionHeight(b) - resolutionHeight(a)),
    allHosters: [...allHosters],
    allHosterMeta: Object.fromEntries(hosterMetaMap.entries()),
  };
}

export function normalizeCatalogPreferences(raw = {}) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const rawOrder = Array.isArray(src.priorityOrder) ? src.priorityOrder : [];
  const order = [];
  for (const item of rawOrder) {
    const k = String(item || '').trim().toLowerCase();
    if (CATALOG_CRITERIA.includes(k) && !order.includes(k)) order.push(k);
  }
  for (const k of DEFAULT_CATALOG_PREFERENCES.priorityOrder) {
    if (!order.includes(k)) order.push(k);
  }

  const rawLangs = Array.isArray(src.preferredLanguages)
    ? src.preferredLanguages
    : (Array.isArray(src.preferredAudioLanguages) ? src.preferredAudioLanguages : []);
  const preferredLanguages = [...new Set(rawLangs.map((l) => normalizeIso639(l)).filter(Boolean))];

  const rawRes = Array.isArray(src.preferredResolutions) ? src.preferredResolutions : [];
  const preferredResolutions = [...new Set(rawRes.map((r) => normalizeResolutionLabel(r)).filter(Boolean))];

  const rawHosters = Array.isArray(src.preferredHosters) ? src.preferredHosters : [];
  const preferredHosters = [...new Set(rawHosters.map((h) => String(h || '').trim()).filter(Boolean))];

  const rawCombos = Array.isArray(src.comboRules) ? src.comboRules : [];
  const comboRules = [];
  for (const r of rawCombos) {
    if (!r || typeof r !== 'object') continue;
    const language = normalizeIso639(r.language || '');
    const resolution = normalizeResolutionLabel(r.resolution || '');
    const hoster = String(r.hoster || '').trim();
    if (!language && !resolution && !hoster) continue;
    comboRules.push({ language, resolution, hoster });
  }

  return {
    priorityOrder: order,
    preferredLanguages,
    preferredResolutions,
    preferredHosters,
    comboRules,
  };
}

export function sanitizeCatalogPreferencesMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    out[String(k).trim()] = normalizeCatalogPreferences(v);
  }
  return out;
}

function comboRuleMatchesHoster(rule, h) {
  if (rule.language && h.language !== rule.language) return false;
  if (rule.resolution && h.resolution !== rule.resolution) return false;
  if (rule.hoster && String(h.name || '').trim().toLowerCase() !== rule.hoster.toLowerCase()) return false;
  return true;
}

function formatComboRuleLabel(rule) {
  return [
    rule.language ? rule.language.toUpperCase() : '',
    rule.resolution || '',
    rule.hoster || '',
  ].filter(Boolean).join(' · ');
}

export function pickPreferredEpisodeChoice(episode, preferences = {}) {
  const norm = normalizeCatalogPreferences(preferences);
  const prefLangs = norm.preferredLanguages;
  const prefRes = norm.preferredResolutions;
  const prefHostersLower = norm.preferredHosters.map((h) => h.toLowerCase());
  const order = norm.priorityOrder;
  const combos = norm.comboRules;

  const langs = Array.isArray(episode?.languages) ? episode.languages : [];
  const resList = Array.isArray(episode?.resolutions) ? episode.resolutions : [];
  const hosters = Array.isArray(episode?.hosters) ? episode.hosters : [];

  const rankOf = (val, prefList) => {
    if (prefList.length === 0) return 0;
    if (!val) return prefList.length + 1;
    const idx = prefList.indexOf(val);
    return idx >= 0 ? idx : prefList.length;
  };

  const comboIndexOf = (h) => {
    for (let i = 0; i < combos.length; i++) {
      if (comboRuleMatchesHoster(combos[i], h)) return i;
    }
    return combos.length;
  };

  const criterionRank = (criterion, h) => {
    if (criterion === 'language') return rankOf(h.language, prefLangs);
    if (criterion === 'resolution') return rankOf(h.resolution, prefRes);
    if (criterion === 'hoster') return rankOf(String(h.name || '').trim().toLowerCase(), prefHostersLower);
    return 0;
  };

  const orderedHosters = [...hosters].sort((a, b) => {
    if (combos.length > 0) {
      const ca = comboIndexOf(a);
      const cb = comboIndexOf(b);
      if (ca !== cb) return ca - cb;
    }
    for (const crit of order) {
      const ra = criterionRank(crit, a);
      const rb = criterionRank(crit, b);
      if (ra !== rb) return ra - rb;
    }
    return resolutionHeight(b.resolution) - resolutionHeight(a.resolution);
  });

  const bestHoster = orderedHosters[0] || null;
  const bestLang = bestHoster?.language
    || prefLangs.find((l) => langs.includes(l))
    || langs[0]
    || '';
  const bestRes = bestHoster?.resolution
    || prefRes.find((r) => resList.includes(r))
    || resList[0]
    || '';

  const hasAnyPrefs = combos.length > 0 || prefLangs.length > 0 || prefRes.length > 0 || prefHostersLower.length > 0;
  let matchedRuleIndex = -1;
  let matchedTier = 'default';
  let reason = 'Default source';

  if (bestHoster && hasAnyPrefs) {
    if (combos.length > 0) {
      const ci = comboIndexOf(bestHoster);
      if (ci < combos.length) {
        matchedRuleIndex = ci;
        matchedTier = ci === 0 ? 'exact' : 'fallback';
        reason = ci === 0
          ? `Matched rule #1: ${formatComboRuleLabel(combos[0])}`
          : `Fallback rule #${ci + 1}: ${formatComboRuleLabel(combos[ci])}`;
      } else {
        matchedRuleIndex = -1;
        matchedTier = 'fallback';
        reason = `Fallback (${bestHoster.name}${bestRes ? ` ${bestRes}` : ''}${bestLang ? ` ${bestLang.toUpperCase()}` : ''}) — no explicit rule matched`;
      }
    } else {
      const topLangOk = prefLangs.length === 0 || bestHoster.language === prefLangs[0];
      const topResOk = prefRes.length === 0 || bestHoster.resolution === prefRes[0];
      const topHostOk = prefHostersLower.length === 0 || String(bestHoster.name || '').trim().toLowerCase() === prefHostersLower[0];
      if (topLangOk && topResOk && topHostOk) {
        matchedTier = 'exact';
        reason = `Matched top preference (${[bestLang.toUpperCase(), bestRes, bestHoster.name].filter(Boolean).join(' · ')})`;
      } else {
        matchedTier = 'fallback';
        const prioLabel = order.map((k) => (k === 'resolution' ? 'quality' : k)).join(' > ');
        reason = `Fallback: ${bestHoster.name}${bestRes ? ` ${bestRes}` : ''}${bestLang ? ` ${bestLang.toUpperCase()}` : ''} (${prioLabel})`;
      }
    }
  }

  return {
    hoster: bestHoster,
    language: bestLang,
    resolution: bestRes,
    orderedHosters,
    matchedTier,
    matchedRuleIndex,
    reason,
  };
}

export function preselectCatalogEpisodes(episodes = [], preferences = {}, { includeFallbacks = true } = {}) {
  const list = Array.isArray(episodes) ? episodes : [];
  const selectedIds = [];
  const picks = {};
  let exactCount = 0;
  let fallbackCount = 0;

  for (const ep of list) {
    if (!ep?.id) continue;
    const pick = pickPreferredEpisodeChoice(ep, preferences);
    picks[ep.id] = pick;
    if (!pick.hoster && !ep.url) continue;
    if (pick.matchedTier === 'exact' || pick.matchedTier === 'default') {
      exactCount += 1;
      selectedIds.push(ep.id);
    } else {
      fallbackCount += 1;
      if (includeFallbacks) selectedIds.push(ep.id);
    }
  }

  return { selectedIds, picks, exactCount, fallbackCount };
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  return v != null ? [v] : [];
}

function extractImageUrl(img) {
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) return extractImageUrl(img[0]);
  if (img && typeof img === 'object') return img.url || img.contentUrl || '';
  return '';
}

function jsonLdTypeSet(node) {
  const raw = node?.['@type'];
  return new Set(asArray(raw).map((t) => String(t || '').toLowerCase()));
}

function jsonLdEpisodeToRaw(ep, fallbackSeason = null) {
  if (!ep || typeof ep !== 'object') return null;
  const video = ep.video || ep.associatedMedia || null;
  const contentUrl = typeof video === 'object' ? (video?.contentUrl || video?.embedUrl || '') : (ep.contentUrl || '');
  const epUrl = ep.url || contentUrl || '';
  const lang = asArray(ep.inLanguage)[0] || asArray(video?.inLanguage)[0] || '';
  const hosters = [];
  if (contentUrl) {
    hosters.push({
      name: 'Direct Stream',
      url: contentUrl,
      language: lang,
      resolution: video?.videoQuality || video?.height || '',
    });
  } else if (epUrl) {
    hosters.push({
      name: 'Episode Page',
      url: epUrl,
      streamType: 'page',
      language: lang,
    });
  }
  return {
    id: ep['@id'] || undefined,
    season: ep.partOfSeason?.seasonNumber ?? fallbackSeason,
    episode: ep.episodeNumber ?? ep.position ?? undefined,
    title: ep.name || ep.headline || '',
    url: epUrl,
    duration: video?.duration || ep.duration || ep.timeRequired || '',
    posterUrl: extractImageUrl(ep.image || video?.thumbnailUrl),
    language: lang,
    hosters,
  };
}

export function discoverJsonLdCatalog(html, { url = '', title = '' } = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    return normalizeCatalog(null, { fallbackTitle: title, baseUrl: url });
  }
  const nodes = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawJson = m[1].trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const collect = (item) => {
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) {
          item.forEach(collect);
          return;
        }
        if (Array.isArray(item['@graph'])) item['@graph'].forEach(collect);
        nodes.push(item);
      };
      collect(parsed);
    } catch {
      // ignore malformed JSON-LD blocks
    }
  }

  for (const node of nodes) {
    const types = jsonLdTypeSet(node);
    if (types.has('tvseries') || types.has('creativeworkseries')) {
      const seasons = [];
      for (const s of asArray(node.containsSeason || node.season)) {
        const sNum = Number(s?.seasonNumber) || (seasons.length + 1);
        const eps = asArray(s?.episode || s?.episodes).map((e) => jsonLdEpisodeToRaw(e, sNum)).filter(Boolean);
        if (eps.length > 0) seasons.push({ season: sNum, title: s?.name || `Season ${sNum}`, episodes: eps });
      }
      const topEps = asArray(node.episode || node.episodes).map((e) => jsonLdEpisodeToRaw(e, 1)).filter(Boolean);
      if (seasons.length === 0 && topEps.length > 0) {
        seasons.push({ season: 1, title: 'Season 1', episodes: topEps });
      }
      if (seasons.length > 0) {
        return normalizeCatalog({
          kind: 'series',
          title: node.name || title,
          year: node.datePublished || node.startDate || null,
          posterUrl: extractImageUrl(node.image),
          seasons,
        }, { fallbackTitle: title, baseUrl: url });
      }
    }
  }

  for (const node of nodes) {
    const types = jsonLdTypeSet(node);
    if (types.has('tvseason')) {
      const sNum = Number(node.seasonNumber) || 1;
      const eps = asArray(node.episode || node.episodes).map((e) => jsonLdEpisodeToRaw(e, sNum)).filter(Boolean);
      if (eps.length > 0) {
        return normalizeCatalog({
          kind: 'series',
          title: node.partOfSeries?.name || node.name || title,
          posterUrl: extractImageUrl(node.image),
          seasons: [{ season: sNum, title: node.name || `Season ${sNum}`, episodes: eps }],
        }, { fallbackTitle: title, baseUrl: url });
      }
    }
  }

  for (const node of nodes) {
    const types = jsonLdTypeSet(node);
    if (types.has('itemlist')) {
      const items = asArray(node.itemListElement)
        .map((el) => {
          const inner = (el?.item && typeof el.item === 'object') ? el.item : el;
          return jsonLdEpisodeToRaw({ ...inner, position: el?.position ?? inner?.position }, null);
        })
        .filter((x) => x && (x.url || x.hosters?.length));
      if (items.length > 0) {
        return normalizeCatalog({
          kind: 'playlist',
          title: node.name || title,
          items,
        }, { fallbackTitle: title, baseUrl: url });
      }
    }
  }

  const singleVideos = [];
  for (const node of nodes) {
    const types = jsonLdTypeSet(node);
    if (types.has('movie') || types.has('videoobject') || types.has('tvepisode')) {
      const item = jsonLdEpisodeToRaw(node, node.partOfSeason?.seasonNumber ?? null);
      if (item && (item.url || item.hosters?.length)) {
        singleVideos.push({ node, item, isMovie: types.has('movie') });
      }
    }
  }
  if (singleVideos.length > 0) {
    const first = singleVideos[0];
    return normalizeCatalog({
      kind: singleVideos.length === 1 && first.isMovie ? 'movie' : 'playlist',
      title: first.node.name || title,
      year: first.node.datePublished || null,
      posterUrl: extractImageUrl(first.node.image || first.node.thumbnailUrl),
      items: singleVideos.map((v) => v.item),
    }, { fallbackTitle: title, baseUrl: url });
  }

  return normalizeCatalog(null, { fallbackTitle: title, baseUrl: url });
}

export function normalizeResolveResult(raw, episode = {}, selection = {}, { baseUrl = '' } = {}) {
  const hoster = selection?.hoster || episode?.hosters?.[0] || null;
  const fallbackBase = baseUrl || episode?.url || '';
  const rawStream = typeof raw === 'string'
    ? raw
    : (raw?.streamUrl || raw?.url || (!raw?.pageUrl ? hoster?.url : '') || '');
  const streamUrl = safeResolveHttpUrl(rawStream, fallbackBase);
  const pageUrl = safeResolveHttpUrl(raw?.pageUrl || (inferStreamType(streamUrl, raw?.streamType || hoster?.streamType) === 'page' ? (streamUrl || episode?.url || '') : ''), fallbackBase);

  const explicitType = raw?.streamType || hoster?.streamType || '';
  const streamType = streamUrl ? inferStreamType(streamUrl, explicitType) : 'page';
  const isPage = streamType === 'page' && Boolean(pageUrl);

  const headers = {};
  for (const src of [hoster?.headers, raw?.headers]) {
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      for (const [k, v] of Object.entries(src)) {
        if (typeof k === 'string' && typeof v === 'string') headers[k] = v;
      }
    }
  }
  if (!headers.Referer && episode?.url && safeResolveHttpUrl(episode.url)) {
    headers.Referer = episode.url;
  }

  return {
    streamUrl: isPage ? '' : streamUrl,
    streamType: isPage ? 'page' : streamType,
    pageUrl: isPage ? pageUrl : safeResolveHttpUrl(raw?.pageUrl || episode?.url || '', fallbackBase),
    headers,
    filename: String(raw?.filename || selection?.filename || '').trim(),
    language: normalizeIso639(raw?.language || selection?.language || hoster?.language || ''),
    resolution: normalizeResolutionLabel(raw?.resolution || selection?.resolution || hoster?.resolution || ''),
    audioTracks: Array.isArray(raw?.audioTracks) ? raw.audioTracks : [],
    subtitleTracks: Array.isArray(raw?.subtitleTracks) ? raw.subtitleTracks : [],
    drm: Boolean(raw?.drm),
  };
}

export function sanitizeUserPlugins(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const code = typeof item.code === 'string' ? item.code.trim() : '';
    if (!code) continue;
    const extracted = extractPluginMetadata(code);
    const id = slugifyPluginId(item.id || extracted.id || item.name || extracted.name);
    if (!id || id === BUILTIN_JSONLD_PLUGIN_META.id || seen.has(id)) continue;
    seen.add(id);
    const name = String(item.name || extracted.name || id).trim();
    const version = String(item.version || extracted.version || '1.0.0').trim();
    const description = String(item.description ?? extracted.description ?? '').trim();
    const matches = (Array.isArray(item.matches) && item.matches.length > 0 ? item.matches : extracted.matches || [])
      .map((m) => String(m || '').trim())
      .filter(Boolean);
    out.push({
      id,
      name,
      version,
      description,
      matches: [...new Set(matches)],
      enabled: item.enabled !== false,
      code,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
    });
  }
  return out;
}
