// Rich media template engine, Movie/Show presets, syntax tokenizer & autocomplete (spec §5).
import { sanitizeFilename, normalizeVideoCodec, normalizeAudioCodec, normalizeChannels } from './naming.js';

export const TEMPLATE_TOKENS = Object.freeze([
  // Core
  { token: '{name}', key: 'name', category: 'core', desc: 'Clean movie or show name (e.g. Die Hard)', example: 'Die Hard' },
  { token: '{title}', key: 'title', category: 'core', desc: 'Full cleaned tab/media title', example: 'Dexter S04E01' },
  { token: '{year}', key: 'year', category: 'core', desc: 'Release or premiere year (e.g. 1988)', example: '1988' },
  { token: '{ext}', key: 'ext', category: 'core', desc: 'Container extension (mkv, mp4, avi, …)', example: 'mkv' },
  { token: '{domain}', key: 'domain', category: 'core', desc: 'Website hostname without www.', example: 'videos.example.org' },
  { token: '{date}', key: 'date', category: 'core', desc: 'UTC download date (YYYY-MM-DD)', example: '2026-12-29' },
  // Show / Episode
  { token: '{showname}', key: 'showname', category: 'show', desc: 'Series / show title (e.g. Dexter)', example: 'Dexter' },
  { token: '{show}', key: 'show', category: 'show', desc: 'Alias for {showname}', example: 'Dexter' },
  { token: '{season}', key: 'season', category: 'show', desc: 'Season number (unpadded, e.g. 4)', example: '4' },
  { token: '{season:00}', key: 'season', fmt: '00', category: 'show', desc: 'Zero-padded 2-digit season (e.g. 04)', example: '04' },
  { token: '{episode}', key: 'episode', category: 'show', desc: 'Episode number (unpadded, e.g. 1)', example: '1' },
  { token: '{episode:00}', key: 'episode', fmt: '00', category: 'show', desc: 'Zero-padded 2-digit episode (e.g. 01)', example: '01' },
  { token: '{episodename}', key: 'episodename', category: 'show', desc: 'Episode title (default language)', example: 'Living the Dream' },
  // Localized titles
  { token: '{ger-name}', key: 'ger-name', category: 'localized', desc: 'German title (falls back to {name})', example: 'Stirb langsam' },
  { token: '{eng-name}', key: 'eng-name', category: 'localized', desc: 'English title (falls back to {name})', example: 'Die Hard' },
  { token: '{ger-showname}', key: 'ger-showname', category: 'localized', desc: 'German show name (falls back to {showname})', example: 'Dexter' },
  { token: '{eng-showname}', key: 'eng-showname', category: 'localized', desc: 'English show name (falls back to {showname})', example: 'Dexter' },
  { token: '{ger-episodename}', key: 'ger-episodename', category: 'localized', desc: 'German episode title (falls back to {episodename})', example: 'Ein Traum wird wahr' },
  { token: '{eng-episodename}', key: 'eng-episodename', category: 'localized', desc: 'English episode title (falls back to {episodename})', example: 'Living the Dream' },
  { token: '{fra-name}', key: 'fra-name', category: 'localized', desc: 'French title (falls back to {name})', example: 'Piège de cristal' },
  { token: '{spa-name}', key: 'spa-name', category: 'localized', desc: 'Spanish title (falls back to {name})', example: 'Jungla de cristal' },
  { token: '{jpn-name}', key: 'jpn-name', category: 'localized', desc: 'Japanese title (falls back to {name})', example: 'ダイ・ハード' },
  // Media / Probed telemetry
  { token: '{resolution}', key: 'resolution', category: 'media', desc: 'Video resolution (e.g. 1080p, 2160p)', example: '1080p' },
  { token: '{width}', key: 'width', category: 'media', desc: 'Video width in pixels (e.g. 1920)', example: '1920' },
  { token: '{height}', key: 'height', category: 'media', desc: 'Video height in pixels (e.g. 1080)', example: '1080' },
  { token: '{vcodec}', key: 'vcodec', category: 'media', desc: 'Normalized video codec (h264, hevc, av1, vp9)', example: 'hevc' },
  { token: '{acodec}', key: 'acodec', category: 'media', desc: 'Normalized audio codec (aac, eac3, ac3, opus)', example: 'eac3' },
  { token: '{channels}', key: 'channels', category: 'media', desc: 'Audio channels (5.1, 2.0, 7.1)', example: '5.1' },
  { token: '{bitrate}', key: 'bitrate', category: 'media', desc: 'Probed stream bitrate (e.g. 4800k)', example: '4800k' },
  { token: '{fps}', key: 'fps', category: 'media', desc: 'Video framerate (e.g. 24, 60)', example: '24' },
  { token: '{lang}', key: 'lang', category: 'media', desc: 'Primary audio 3-letter ISO 639-2 code', example: 'deu' },
]);

const KNOWN_BASE_KEYS = new Set(TEMPLATE_TOKENS.map((t) => t.key));
const TOKEN_CATEGORY_BY_KEY = new Map(TEMPLATE_TOKENS.map((t) => [t.key, t.category]));
const TOKEN_DESC_BY_KEY = new Map(TEMPLATE_TOKENS.map((t) => [t.key, t.desc]));

const LOCALIZED_RE = /^([a-z]{2,3})-(name|showname|episodename)$/i;

const LANG_ALIAS = {
  de: 'ger',
  deu: 'ger',
  ger: 'ger',
  en: 'eng',
  eng: 'eng',
  fr: 'fra',
  fre: 'fra',
  fra: 'fra',
  es: 'spa',
  spa: 'spa',
  ja: 'jpn',
  jpn: 'jpn',
  it: 'ita',
  ita: 'ita',
};

export const BUILTIN_TEMPLATE_PRESETS = Object.freeze([
  {
    id: 'bilingual-de-en',
    name: 'Bilingual DE/EN (Movie + Show)',
    builtin: true,
    movie: {
      filename: '{name} ({year}).{ext}',
      containerTitle: '{name} ({year})',
      videoTitle: '{name}',
      videoLanguage: 'deu',
      audioRules: [
        { language: 'deu', title: '{ger-name}' },
        { language: 'eng', title: '{eng-name}' },
      ],
      subtitleRules: [
        { language: 'deu', title: '{ger-name} (DE)' },
        { language: 'eng', title: '{eng-name} (EN)' },
      ],
    },
    show: {
      filename: '{showname} - S{season:00}E{episode:00}.{ext}',
      containerTitle: '{showname} - S{season:00}E{episode:00} - {episodename}',
      videoTitle: '{showname} - S{season:00}E{episode:00}',
      videoLanguage: 'deu',
      audioRules: [
        { language: 'deu', title: '{ger-episodename}' },
        { language: 'eng', title: '{eng-episodename}' },
      ],
      subtitleRules: [
        { language: 'deu', title: '{ger-episodename} (DE)' },
        { language: 'eng', title: '{eng-episodename} (EN)' },
      ],
    },
  },
  {
    id: 'plex-jellyfin',
    name: 'Plex / Jellyfin Library',
    builtin: true,
    movie: {
      filename: '{name} ({year}) [{resolution}].{ext}',
      containerTitle: '{name} ({year})',
      videoTitle: '{name} [{resolution} {vcodec}]',
      videoLanguage: 'eng',
      audioRules: [
        { language: 'eng', title: '{eng-name} ({acodec} {channels})' },
        { language: 'deu', title: '{ger-name} ({acodec} {channels})' },
      ],
      subtitleRules: [
        { language: 'eng', title: 'English' },
        { language: 'deu', title: 'Deutsch' },
      ],
    },
    show: {
      filename: '{showname} - S{season:00}E{episode:00} - {episodename}.{ext}',
      containerTitle: '{showname} - S{season:00}E{episode:00} - {episodename}',
      videoTitle: '{showname} S{season:00}E{episode:00} [{resolution}]',
      videoLanguage: 'eng',
      audioRules: [
        { language: 'eng', title: '{eng-episodename}' },
        { language: 'deu', title: '{ger-episodename}' },
      ],
      subtitleRules: [
        { language: 'eng', title: 'English' },
        { language: 'deu', title: 'Deutsch' },
      ],
    },
  },
  {
    id: 'scene-technical',
    name: 'Technical Codec / Channels',
    builtin: true,
    movie: {
      filename: '{name} ({year}) ({vcodec}).{channels}.{ext}',
      containerTitle: '{name} ({year})',
      videoTitle: '{name} ({vcodec})',
      videoLanguage: '',
      audioRules: [
        { language: 'deu', title: 'Deutsch ({acodec} {channels})' },
        { language: 'eng', title: 'English ({acodec} {channels})' },
      ],
      subtitleRules: [],
    },
    show: {
      filename: '{showname} - {season}x{episode:00} ({vcodec}).{channels}.{ext}',
      containerTitle: '{showname} - {season}x{episode:00}',
      videoTitle: '{showname} {season}x{episode:00} ({vcodec})',
      videoLanguage: '',
      audioRules: [
        { language: 'deu', title: '{ger-episodename} ({acodec} {channels})' },
        { language: 'eng', title: '{eng-episodename} ({acodec} {channels})' },
      ],
      subtitleRules: [],
    },
  },
  {
    id: 'clean-minimal',
    name: 'Clean Minimal',
    builtin: true,
    movie: {
      filename: '{name}.{ext}',
      containerTitle: '{name}',
      videoTitle: '',
      videoLanguage: '',
      audioRules: [],
      subtitleRules: [],
    },
    show: {
      filename: '{showname} - S{season:00}E{episode:00}.{ext}',
      containerTitle: '{showname} - S{season:00}E{episode:00}',
      videoTitle: '',
      videoLanguage: '',
      audioRules: [],
      subtitleRules: [],
    },
  },
]);

export const DEMO_TEMPLATE_SAMPLES = Object.freeze([
  {
    id: 'sample-show',
    label: '📺 Show: Dexter S04E01 (1080p HEVC · 5.1)',
    kind: 'show',
    name: 'Dexter',
    showname: 'Dexter',
    title: 'Dexter S04E01 - Living the Dream',
    year: 2006,
    season: 4,
    episode: 1,
    episodename: 'Living the Dream',
    titles: { eng: 'Dexter', ger: 'Dexter', deu: 'Dexter' },
    episodeTitles: { eng: 'Living the Dream', ger: 'Ein Traum wird wahr', deu: 'Ein Traum wird wahr' },
    resolution: '1080p',
    width: 1920,
    height: 1080,
    vcodec: 'hevc',
    acodec: 'eac3',
    channels: '5.1',
    bitrate: '4800k',
    fps: 24,
    lang: 'deu',
    domain: 'videos.example.org',
    container: 'mkv',
  },
  {
    id: 'sample-movie',
    label: '🎬 Movie: Die Hard (1988) (2160p AV1 · 5.1)',
    kind: 'movie',
    name: 'Die Hard',
    showname: 'Die Hard',
    title: 'Die Hard (1988)',
    year: 1988,
    season: null,
    episode: null,
    episodename: '',
    titles: { eng: 'Die Hard', ger: 'Stirb langsam', deu: 'Stirb langsam', fra: 'Piège de cristal', spa: 'Jungla de cristal' },
    episodeTitles: {},
    resolution: '2160p',
    width: 3840,
    height: 2160,
    vcodec: 'av1',
    acodec: 'eac3',
    channels: '5.1',
    bitrate: '14200k',
    fps: 24,
    lang: 'deu',
    domain: 'cinema.example.org',
    container: 'mkv',
  },
]);

function lookupLocalized(map, rawLang, fallback) {
  if (!map || typeof map !== 'object') return fallback;
  const lower = String(rawLang || '').toLowerCase();
  const canon = LANG_ALIAS[lower] || lower;
  const alt = canon === 'ger' ? 'deu' : (canon === 'deu' ? 'ger' : canon);
  return map[lower] || map[canon] || map[alt] || fallback;
}

function formatUtcDate(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function renderTemplate(template, ctx = {}, { forFilename = false, now = new Date() } = {}) {
  const mi = ctx.mediaInfo || {};
  const name = ctx.name || ctx.showname || ctx.title || '';
  const showname = ctx.showname || ctx.show || ctx.name || ctx.title || '';
  const episodename = ctx.episodename || '';
  const height = ctx.height || mi.height || 0;
  const width = ctx.width || mi.width || 0;
  const resolution = ctx.resolution || (height ? `${height}p` : '');
  const bitrateKbps = ctx.bitrateKbps || mi.bitrateKbps || 0;
  const bitrate = ctx.bitrate || (bitrateKbps ? `${Math.round(bitrateKbps)}k` : '');
  const ext = ctx.ext || ctx.container || 'mkv';

  const values = {
    name,
    title: ctx.title || name,
    showname,
    show: showname,
    season: ctx.season !== undefined && ctx.season !== null ? ctx.season : '',
    episode: ctx.episode !== undefined && ctx.episode !== null ? ctx.episode : '',
    episodename,
    year: ctx.year || '',
    domain: String(ctx.domain || '').replace(/^www\./i, ''),
    date: formatUtcDate(now),
    resolution,
    width: width || '',
    height: height || '',
    vcodec: normalizeVideoCodec(ctx.vcodec || mi.vcodec || ''),
    acodec: normalizeAudioCodec(ctx.acodec || mi.acodec || ''),
    channels: normalizeChannels(ctx.channels || mi.channels || ''),
    bitrate,
    fps: ctx.fps || mi.fps || '',
    lang: ctx.lang || '',
    ext,
  };

  const resolveKey = (rawKey, fmt) => {
    const key = String(rawKey || '').toLowerCase();
    let val = values[key];
    if (val === undefined) {
      const lm = LOCALIZED_RE.exec(key);
      if (lm) {
        const [, langCode, field] = lm;
        if (field === 'episodename') {
          val = lookupLocalized(ctx.episodeTitles, langCode, episodename || name);
        } else if (field === 'showname') {
          val = lookupLocalized(ctx.titles, langCode, showname);
        } else {
          val = lookupLocalized(ctx.titles, langCode, name);
        }
      }
    }
    if (val === undefined || val === null || val === '') return '';
    if (fmt && /^0+$/.test(fmt) && Number.isFinite(Number(val))) {
      return String(val).padStart(fmt.length, '0');
    }
    return String(val);
  };

  let base = String(template || '');
  if (forFilename) {
    base = base.replace(/\.\{ext\}\s*$/i, '');
  }

  let rendered = base
    .replace(/\s*[\[\(]\{([a-z0-9_-]+)(?::([^}]+))?\}[\]\)]/gi, (whole, key, fmt) => {
      const v = resolveKey(key, fmt);
      return v ? whole.replace(/\{[^}]+\}/, v) : '';
    })
    .replace(/\.\{([a-z0-9_-]+)(?::([^}]+))?\}/gi, (_, key, fmt) => {
      const v = resolveKey(key, fmt);
      return v ? `.${v}` : '';
    })
    .replace(/\{([a-z0-9_-]+)(?::([^}]+))?\}/gi, (_, key, fmt) => resolveKey(key, fmt));

  rendered = rendered
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+-\s*$/g, '')
    .trim();

  if (forFilename) {
    return sanitizeFilename(rendered);
  }
  return rendered;
}

export function applyMediaPreset(preset, mediaCtx = {}, { audioCount = 0, subtitleCount = 0 } = {}) {
  const isShow = mediaCtx.kind === 'show'
    || (mediaCtx.kind !== 'movie' && (mediaCtx.season !== null && mediaCtx.season !== undefined && mediaCtx.season !== ''));
  const kind = isShow ? 'show' : 'movie';
  const branch = (preset && preset[kind]) || BUILTIN_TEMPLATE_PRESETS[0][kind];

  const filename = renderTemplate(branch.filename || '{name}.{ext}', mediaCtx, { forFilename: true });
  const containerTitle = renderTemplate(branch.containerTitle || branch.filename || '{name}', mediaCtx, { forFilename: false });
  const videoTitle = branch.videoTitle ? renderTemplate(branch.videoTitle, mediaCtx, { forFilename: false }) : '';
  const videoLanguage = branch.videoLanguage || '';

  const aRules = Array.isArray(branch.audioRules) ? branch.audioRules : [];
  const sRules = Array.isArray(branch.subtitleRules) ? branch.subtitleRules : [];

  const aTotal = Math.max(audioCount, aRules.length);
  const audioTracks = [];
  for (let i = 0; i < aTotal; i++) {
    const r = aRules[i];
    if (!r) {
      audioTracks.push({ index: i, language: '', title: '' });
    } else {
      audioTracks.push({
        index: i,
        language: r.language || '',
        title: r.title ? renderTemplate(r.title, mediaCtx, { forFilename: false }) : '',
      });
    }
  }

  const sTotal = Math.max(subtitleCount, sRules.length);
  const subtitleTracks = [];
  for (let i = 0; i < sTotal; i++) {
    const r = sRules[i];
    if (!r) {
      subtitleTracks.push({ index: i, language: '', title: '' });
    } else {
      subtitleTracks.push({
        index: i,
        language: r.language || '',
        title: r.title ? renderTemplate(r.title, mediaCtx, { forFilename: false }) : '',
      });
    }
  }

  return {
    kind,
    filename,
    containerTitle,
    videoTitle,
    videoLanguage,
    audioTracks,
    subtitleTracks,
  };
}

export function tokenizeTemplate(template = '') {
  const src = String(template || '');
  const out = [];
  const re = /\{([a-z0-9_-]+)(?::([^}]+))?\}/gi;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) {
      out.push({ type: 'literal', raw: src.slice(last, m.index), category: 'literal', desc: '' });
    }
    const raw = m[0];
    const key = m[1].toLowerCase();
    let category = TOKEN_CATEGORY_BY_KEY.get(key) || null;
    let desc = TOKEN_DESC_BY_KEY.get(key) || '';
    if (!category && LOCALIZED_RE.test(key)) {
      category = 'localized';
      const [, lang, field] = LOCALIZED_RE.exec(key);
      desc = `Localized ${lang.toUpperCase()} ${field}`;
    }
    if (!category) {
      category = 'invalid';
      desc = `Unknown token ${raw}`;
    }
    out.push({ type: 'token', raw, key, fmt: m[2] || '', category, desc });
    last = re.lastIndex;
  }
  if (last < src.length) {
    out.push({ type: 'literal', raw: src.slice(last), category: 'literal', desc: '' });
  }
  return out;
}

export function getAutocompleteTokens(text = '', cursorPos = text.length) {
  const src = String(text || '');
  const pos = Math.max(0, Math.min(src.length, Number(cursorPos) || 0));
  const before = src.slice(0, pos);
  const openIdx = before.lastIndexOf('{');
  if (openIdx < 0) return { active: false, replaceStart: -1, replaceEnd: pos, query: '', items: [] };
  const closeIdx = before.lastIndexOf('}');
  if (closeIdx > openIdx) return { active: false, replaceStart: -1, replaceEnd: pos, query: '', items: [] };

  const query = before.slice(openIdx + 1).toLowerCase();
  const items = TEMPLATE_TOKENS.filter((t) =>
    t.token.toLowerCase().includes(query)
    || t.key.toLowerCase().includes(query)
    || t.desc.toLowerCase().includes(query),
  );
  return {
    active: items.length > 0,
    replaceStart: openIdx,
    replaceEnd: pos,
    query,
    items,
  };
}

export function resolvePresetById(presetId, userPresets = []) {
  const all = [...BUILTIN_TEMPLATE_PRESETS, ...(Array.isArray(userPresets) ? userPresets : [])];
  return all.find((p) => p.id === presetId) || BUILTIN_TEMPLATE_PRESETS[0];
}
