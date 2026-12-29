// Rich media template engine, field modifiers, Movie/Show presets, syntax tokenizer & autocomplete (spec §5).
import { sanitizeFilename, normalizeVideoCodec, normalizeAudioCodec, normalizeChannels } from './naming.js';
import { normalizeIso639 } from './languages.js';

export const NUMERIC_FIELDS = Object.freeze(new Set(['year', 'season', 'episode', 'width', 'height', 'fps']));
export const LOCALIZABLE_TEXT_FIELDS = Object.freeze(new Set(['name', 'showname', 'show', 'episodename', 'title']));

export const LANG_ALIAS = Object.freeze({
  de: 'ger',
  at: 'ger',
  ch: 'ger',
  deu: 'ger',
  ger: 'ger',
  en: 'eng',
  us: 'eng',
  uk: 'eng',
  gb: 'eng',
  au: 'eng',
  ca: 'eng',
  eng: 'eng',
  fr: 'fra',
  fre: 'fra',
  fra: 'fra',
  es: 'spa',
  esp: 'spa',
  mx: 'spa',
  spa: 'spa',
  ja: 'jpn',
  jp: 'jpn',
  jpn: 'jpn',
  it: 'ita',
  ita: 'ita',
  ko: 'kor',
  kr: 'kor',
  kor: 'kor',
  pt: 'por',
  br: 'por',
  por: 'por',
  ru: 'rus',
  rus: 'rus',
  nl: 'nld',
  dut: 'nld',
  nld: 'nld',
  pl: 'pol',
  pol: 'pol',
  zh: 'zho',
  cn: 'zho',
  tw: 'zho',
  chi: 'zho',
  zho: 'zho',
});

const LANG_LABEL = Object.freeze({
  ger: 'German',
  deu: 'German',
  de: 'German',
  eng: 'English',
  en: 'English',
  us: 'US English',
  uk: 'UK English',
  fra: 'French',
  fr: 'French',
  spa: 'Spanish',
  es: 'Spanish',
  jpn: 'Japanese',
  jp: 'Japanese',
  ita: 'Italian',
  it: 'Italian',
  kor: 'Korean',
  kr: 'Korean',
  por: 'Portuguese',
  rus: 'Russian',
  nld: 'Dutch',
  pol: 'Polish',
  zho: 'Chinese',
});

export const TEMPLATE_TOKENS = Object.freeze([
  // Core
  { token: '{name}', key: 'name', category: 'core', desc: 'Clean movie or show name (supports :lang and :len)', example: 'Die Hard' },
  { token: '{name:ger}', key: 'name', fmt: 'ger', category: 'localized', desc: 'Localized German name from online DB', example: 'Stirb langsam' },
  { token: '{name:15}', key: 'name', fmt: '15', category: 'core', desc: 'Shorten name to 15 chars with ellipsis (…)', example: 'Die Hard with…' },
  { token: '{name:us,15}', key: 'name', fmt: 'us,15', category: 'localized', desc: 'US title alias shortened to 15 chars with ellipsis (…)', example: 'Die Hard with…' },
  { token: '{title}', key: 'title', category: 'core', desc: 'Full cleaned tab/media title (supports :len)', example: 'Dexter S04E01' },
  { token: '{year}', key: 'year', category: 'core', desc: 'Release or premiere year (e.g. 1988)', example: '1988' },
  { token: '{year:0000}', key: 'year', fmt: '0000', category: 'core', desc: '4-digit zero-padded release year', example: '1988' },
  { token: '{ext}', key: 'ext', category: 'core', desc: 'Container extension (mkv, mp4, avi, …)', example: 'mkv' },
  { token: '{domain}', key: 'domain', category: 'core', desc: 'Website hostname without www.', example: 'videos.example.org' },
  { token: '{date}', key: 'date', category: 'core', desc: 'UTC download date (YYYY-MM-DD)', example: '2026-12-29' },
  // Show / Episode
  { token: '{showname}', key: 'showname', category: 'show', desc: 'Series / show title (supports :lang,:len)', example: 'Dexter' },
  { token: '{show}', key: 'show', category: 'show', desc: 'Alias for {showname}', example: 'Dexter' },
  { token: '{season}', key: 'season', category: 'show', desc: 'Season number (unpadded, e.g. 4)', example: '4' },
  { token: '{season:00}', key: 'season', fmt: '00', category: 'show', desc: 'Zero-padded 2-digit season (e.g. 04)', example: '04' },
  { token: '{episode}', key: 'episode', category: 'show', desc: 'Episode number (unpadded, e.g. 1)', example: '1' },
  { token: '{episode:00}', key: 'episode', fmt: '00', category: 'show', desc: 'Zero-padded 2-digit episode (e.g. 01)', example: '01' },
  { token: '{episodename}', key: 'episodename', category: 'show', desc: 'Episode title (supports :lang,:len)', example: 'Living the Dream' },
  { token: '{episodename:ger}', key: 'episodename', fmt: 'ger', category: 'localized', desc: 'German episode title from online DB', example: 'Ein Traum wird wahr' },
  { token: '{episodename:us,18}', key: 'episodename', fmt: 'us,18', category: 'localized', desc: 'US episode title shortened to 18 chars (…)', example: 'Living the Dream' },
  // Legacy prefix localized tokens (still fully supported)
  { token: '{ger-name}', key: 'ger-name', category: 'localized', desc: 'German title (alias for {name:ger})', example: 'Stirb langsam' },
  { token: '{eng-name}', key: 'eng-name', category: 'localized', desc: 'English title (alias for {name:eng})', example: 'Die Hard' },
  { token: '{ger-showname}', key: 'ger-showname', category: 'localized', desc: 'German show name (alias for {showname:ger})', example: 'Dexter' },
  { token: '{eng-showname}', key: 'eng-showname', category: 'localized', desc: 'English show name (alias for {showname:eng})', example: 'Dexter' },
  { token: '{ger-episodename}', key: 'ger-episodename', category: 'localized', desc: 'German episode title (alias for {episodename:ger})', example: 'Ein Traum wird wahr' },
  { token: '{eng-episodename}', key: 'eng-episodename', category: 'localized', desc: 'English episode title (alias for {episodename:eng})', example: 'Living the Dream' },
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

const TOKEN_CATEGORY_BY_KEY = new Map();
const TOKEN_DESC_BY_KEY = new Map();
for (const t of TEMPLATE_TOKENS) {
  if (!t.fmt && !TOKEN_CATEGORY_BY_KEY.has(t.key)) {
    TOKEN_CATEGORY_BY_KEY.set(t.key, t.category);
    TOKEN_DESC_BY_KEY.set(t.key, t.desc);
  }
}

const LOCALIZED_RE = /^([a-z]{2,3})-(name|showname|episodename)$/i;

export function parseFieldModifier(rawKey, rawFmt) {
  const key = String(rawKey || '').toLowerCase();
  const fmt = String(rawFmt || '').trim();
  if (!fmt) return { valid: true, kind: 'none', padWidth: 0, lang: null, maxLen: null };

  if (NUMERIC_FIELDS.has(key)) {
    if (/^0+$/.test(fmt)) {
      return { valid: true, kind: 'numeric', padWidth: fmt.length, lang: null, maxLen: null };
    }
    return { valid: false, error: `Numeric field "${key}" expects zero-padding like :00 or :0000` };
  }

  const parts = fmt.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 2) {
    return { valid: false, error: `Invalid modifier ":${fmt}"` };
  }
  let lang = null;
  let maxLen = null;
  for (const part of parts) {
    if (/^[1-9]\d*$/.test(part)) {
      if (maxLen !== null) return { valid: false, error: `Duplicate length modifier "${part}"` };
      maxLen = parseInt(part, 10);
    } else if (/^[a-z]{2,3}$/i.test(part)) {
      if (lang !== null) return { valid: false, error: `Duplicate language modifier "${part}"` };
      lang = part.toLowerCase();
    } else {
      return { valid: false, error: `Invalid text modifier "${part}" (use language alias and/or max length)` };
    }
  }
  return { valid: true, kind: 'text', padWidth: 0, lang, maxLen };
}

export function truncateWithEllipsis(text, maxLen) {
  const s = String(text ?? '');
  const limit = Number(maxLen);
  if (!Number.isInteger(limit) || limit <= 0 || s.length <= limit) return s;
  if (limit === 1) return s.slice(0, 1);
  const head = s.slice(0, limit - 1).replace(/[\s,]+$/, '');
  return `${head}…`;
}

export const BUILTIN_TEMPLATE_PRESETS = Object.freeze([
  {
    id: 'bilingual-de-en',
    name: 'Bilingual DE/EN (Movie + Show)',
    builtin: true,
    movie: {
      filename: '{name} ({year:0000}).{ext}',
      containerTitle: '{name} ({year:0000})',
      videoTitle: '{name}',
      videoLanguage: 'deu',
      audioRules: [
        { language: 'deu', title: '{name:ger}' },
        { language: 'eng', title: '{name:us}' },
      ],
      subtitleRules: [
        { language: 'deu', title: '{name:ger} (DE)' },
        { language: 'eng', title: '{name:us} (EN)' },
      ],
    },
    show: {
      filename: '{showname} - S{season:00}E{episode:00}.{ext}',
      containerTitle: '{showname} - S{season:00}E{episode:00} - {episodename:30}',
      videoTitle: '{showname} - S{season:00}E{episode:00}',
      videoLanguage: 'deu',
      audioRules: [
        { language: 'deu', title: '{episodename:ger}' },
        { language: 'eng', title: '{episodename:us}' },
      ],
      subtitleRules: [
        { language: 'deu', title: '{episodename:ger} (DE)' },
        { language: 'eng', title: '{episodename:us} (EN)' },
      ],
    },
  },
  {
    id: 'plex-jellyfin',
    name: 'Plex / Jellyfin Library',
    builtin: true,
    movie: {
      filename: '{name} ({year:0000}) [{resolution}].{ext}',
      containerTitle: '{name} ({year:0000})',
      videoTitle: '{name} [{resolution} {vcodec}]',
      videoLanguage: 'eng',
      audioRules: [
        { language: 'eng', title: '{name:us} ({acodec} {channels})' },
        { language: 'deu', title: '{name:ger} ({acodec} {channels})' },
      ],
      subtitleRules: [
        { language: 'eng', title: 'English' },
        { language: 'deu', title: 'Deutsch' },
      ],
    },
    show: {
      filename: '{showname} - S{season:00}E{episode:00} - {episodename:35}.{ext}',
      containerTitle: '{showname} - S{season:00}E{episode:00} - {episodename}',
      videoTitle: '{showname} S{season:00}E{episode:00} [{resolution}]',
      videoLanguage: 'eng',
      audioRules: [
        { language: 'eng', title: '{episodename:us}' },
        { language: 'deu', title: '{episodename:ger}' },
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
      filename: '{name} ({year:0000}) ({vcodec}).{channels}.{ext}',
      containerTitle: '{name} ({year:0000})',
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
        { language: 'deu', title: '{episodename:ger} ({acodec} {channels})' },
        { language: 'eng', title: '{episodename:us} ({acodec} {channels})' },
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
    titles: { eng: 'Dexter', us: 'Dexter', ger: 'Dexter', deu: 'Dexter' },
    episodeTitles: { eng: 'Living the Dream', us: 'Living the Dream', ger: 'Ein Traum wird wahr', deu: 'Ein Traum wird wahr' },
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
    titles: { eng: 'Die Hard', us: 'Die Hard', ger: 'Stirb langsam', deu: 'Stirb langsam', fra: 'Piège de cristal', spa: 'Jungla de cristal', jpn: 'ダイ・ハード' },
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

  const resolveLocalizedField = (field, langCode, fallback) => {
    if (field === 'episodename') {
      return lookupLocalized(ctx.episodeTitles, langCode, fallback || episodename || name);
    }
    return lookupLocalized(ctx.titles, langCode, fallback);
  };

  const resolveKey = (rawKey, fmt) => {
    const key = String(rawKey || '').toLowerCase();
    const mod = parseFieldModifier(key, fmt);
    let val = values[key];
    if (val === undefined) {
      const lm = LOCALIZED_RE.exec(key);
      if (lm) {
        const [, langCode, field] = lm;
        val = resolveLocalizedField(field, langCode, field === 'showname' ? showname : (field === 'episodename' ? (episodename || name) : name));
      }
    } else if (mod.valid && mod.kind === 'text' && mod.lang && LOCALIZABLE_TEXT_FIELDS.has(key)) {
      const targetField = key === 'show' ? 'showname' : key;
      val = resolveLocalizedField(targetField, mod.lang, String(val));
    }

    if (val === undefined || val === null || val === '') return '';

    if (mod.valid && mod.kind === 'numeric' && mod.padWidth > 0 && Number.isFinite(Number(val))) {
      return String(Math.trunc(Number(val))).padStart(mod.padWidth, '0');
    }

    let strVal = String(val);
    if (mod.valid && mod.kind === 'text' && mod.maxLen) {
      strVal = truncateWithEllipsis(strVal, mod.maxLen);
    }
    return strVal;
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
    const fmt = m[2] || '';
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
    } else if (fmt) {
      const mod = parseFieldModifier(key, fmt);
      if (!mod.valid) {
        category = 'invalid';
        desc = mod.error;
      } else if (mod.kind === 'numeric') {
        desc = `${desc} — zero-padded to ${mod.padWidth} digits`;
      } else if (mod.kind === 'text') {
        const modNotes = [];
        if (mod.lang) {
          category = 'localized';
          const lbl = LANG_LABEL[mod.lang] || mod.lang.toUpperCase();
          modNotes.push(`${lbl} title alias`);
        }
        if (mod.maxLen) {
          modNotes.push(`max ${mod.maxLen} chars (ellipsis …)`);
        }
        if (modNotes.length > 0) desc = `${desc} — ${modNotes.join(', ')}`;
      }
    }
    out.push({ type: 'token', raw, key, fmt, category, desc });
    last = re.lastIndex;
  }
  if (last < src.length) {
    out.push({ type: 'literal', raw: src.slice(last), category: 'literal', desc: '' });
  }
  return out;
}

function buildModifierSuggestions(key, afterColon, sampleCtx) {
  const baseCat = TOKEN_CATEGORY_BY_KEY.get(key) || 'core';
  const ctx = sampleCtx || DEMO_TEMPLATE_SAMPLES[0];
  const makeExample = (tok) => renderTemplate(tok, ctx, { forFilename: false }) || tok;

  if (NUMERIC_FIELDS.has(key)) {
    const pads = key === 'year'
      ? [
          { fmt: '0000', desc: '4-digit zero-padded year' },
          { fmt: '00', desc: '2-digit padded year' },
        ]
      : key === 'width' || key === 'height'
        ? [
            { fmt: '0000', desc: '4-digit padded pixels' },
          ]
        : [
            { fmt: '00', desc: `2-digit zero-padded ${key}` },
            { fmt: '000', desc: `3-digit zero-padded ${key}` },
            { fmt: '0000', desc: `4-digit zero-padded ${key}` },
          ];
    const q = afterColon.toLowerCase();
    return pads
      .filter((p) => !q || p.fmt.startsWith(q))
      .map((p) => {
        const token = `{${key}:${p.fmt}}`;
        return { token, key, fmt: p.fmt, category: baseCat, desc: p.desc, example: makeExample(token) };
      });
  }

  const isLocalizable = LOCALIZABLE_TEXT_FIELDS.has(key);
  const commaIdx = afterColon.indexOf(',');
  if (commaIdx >= 0) {
    const first = afterColon.slice(0, commaIdx).trim().toLowerCase();
    const rest = afterColon.slice(commaIdx + 1).trim().toLowerCase();
    const lengths = ['10', '15', '20', '25', '30', '40'];
    return lengths
      .filter((len) => !rest || len.startsWith(rest))
      .map((len) => {
        const fmt = `${first},${len}`;
        const token = `{${key}:${fmt}}`;
        const lbl = LANG_LABEL[first] || first.toUpperCase();
        return {
          token,
          key,
          fmt,
          category: /^[a-z]{2,3}$/i.test(first) ? 'localized' : baseCat,
          desc: `${lbl} alias, max ${len} chars with ellipsis (…)`,
          example: makeExample(token),
        };
      });
  }

  const q = afterColon.trim().toLowerCase();
  const candidates = [];
  if (isLocalizable) {
    for (const [code, label] of [
      ['ger', 'German title alias'],
      ['eng', 'English title alias'],
      ['us', 'US title alias'],
      ['uk', 'UK title alias'],
      ['fra', 'French title alias'],
      ['spa', 'Spanish title alias'],
      ['jpn', 'Japanese title alias'],
      ['ita', 'Italian title alias'],
    ]) {
      candidates.push({ fmt: code, category: 'localized', desc: label });
    }
    candidates.push(
      { fmt: 'ger,15', category: 'localized', desc: 'German alias, max 15 chars (…)' },
      { fmt: 'us,15', category: 'localized', desc: 'US alias, max 15 chars (…)' },
      { fmt: 'ger,25', category: 'localized', desc: 'German alias, max 25 chars (…)' },
      { fmt: 'us,25', category: 'localized', desc: 'US alias, max 25 chars (…)' },
    );
  }
  for (const len of ['15', '20', '30', '40']) {
    candidates.push({ fmt: len, category: baseCat, desc: `Shorten to max ${len} chars with ellipsis (…)` });
  }

  return candidates
    .filter((c) => !q || c.fmt.includes(q) || c.desc.toLowerCase().includes(q))
    .map((c) => {
      const token = `{${key}:${c.fmt}}`;
      return { token, key, fmt: c.fmt, category: c.category, desc: c.desc, example: makeExample(token) };
    });
}

export function getAutocompleteTokens(text = '', cursorPos = text.length, sampleCtx = null) {
  const src = String(text || '');
  const pos = Math.max(0, Math.min(src.length, Number(cursorPos) || 0));
  const before = src.slice(0, pos);
  const openIdx = before.lastIndexOf('{');
  if (openIdx < 0) return { active: false, replaceStart: -1, replaceEnd: pos, query: '', items: [] };
  const closeIdx = before.lastIndexOf('}');
  if (closeIdx > openIdx) return { active: false, replaceStart: -1, replaceEnd: pos, query: '', items: [] };

  const inside = before.slice(openIdx + 1);
  const colonIdx = inside.indexOf(':');
  if (colonIdx > 0) {
    const key = inside.slice(0, colonIdx).toLowerCase();
    if (TOKEN_CATEGORY_BY_KEY.has(key) || LOCALIZED_RE.test(key)) {
      const afterColon = inside.slice(colonIdx + 1);
      const items = buildModifierSuggestions(key, afterColon, sampleCtx);
      return {
        active: items.length > 0,
        replaceStart: openIdx,
        replaceEnd: pos,
        query: inside.toLowerCase(),
        items,
      };
    }
  }

  const query = inside.toLowerCase();
  const items = TEMPLATE_TOKENS
    .filter((t) =>
      t.token.toLowerCase().includes(query)
      || t.key.toLowerCase().includes(query)
      || t.desc.toLowerCase().includes(query),
    )
    .map((t) => (sampleCtx
      ? { ...t, example: renderTemplate(t.token, sampleCtx, { forFilename: false }) || t.example }
      : t));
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

function cleanTrackLang(raw) {
  const norm = normalizeIso639(raw || '');
  return norm && norm !== 'und' ? norm : '';
}

function isGenericStreamTitle(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return !s || /^(?:default|main|primary|sound|audio(?:\s*\d+)?|track(?:\s*\d+)?|stream(?:\s*\d+)?|subtitle(?:\s*\d+)?|sub(?:\s*\d+)?|und|unknown)$/.test(s);
}

function buildLocalizedItemTitle(isShow, lang, metaCtx) {
  if (!metaCtx) return '';
  const l = cleanTrackLang(lang);
  if (isShow) {
    const ep = l
      ? renderTemplate(`{episodename:${l}}`, metaCtx, { forFilename: false })
      : renderTemplate('{episodename}', metaCtx, { forFilename: false });
    if (ep) return ep;
    const showPart = l
      ? renderTemplate(`{showname:${l}} - S{season:00}E{episode:00}`, metaCtx, { forFilename: false })
      : renderTemplate('{showname} - S{season:00}E{episode:00}', metaCtx, { forFilename: false });
    return showPart;
  }
  return l
    ? renderTemplate(`{name:${l}}`, metaCtx, { forFilename: false })
    : renderTemplate('{name}', metaCtx, { forFilename: false });
}

export function resolveStreamMetadataPlan({
  resolvedMeta = null,
  preset = null,
  domainRule = null,
  settings = {},
  audioTracks = [],
  subtitleTracks = [],
  fallbackFilename = 'stream',
  container = 'mkv',
  mediaInfo = null,
  domain = '',
  resolution = '',
  vcodec = '',
  acodec = '',
  channels = '',
} = {}) {
  const metaCtx = {
    ...(resolvedMeta || { name: fallbackFilename, showname: fallbackFilename, title: fallbackFilename }),
    domain: domain || resolvedMeta?.domain || '',
    container: container || 'mkv',
    resolution,
    vcodec,
    acodec,
    channels,
    mediaInfo: mediaInfo || null,
  };
  const isShow = metaCtx.kind === 'show'
    || (metaCtx.kind !== 'movie' && metaCtx.season !== null && metaCtx.season !== undefined && metaCtx.season !== '');
  const kind = isShow ? 'show' : 'movie';
  const branch = preset && preset[kind] ? preset[kind] : null;
  const hasRealMeta = Boolean(
    resolvedMeta && (
      resolvedMeta.episodename
      || resolvedMeta.showname
      || resolvedMeta.name
      || Object.keys(resolvedMeta.titles || {}).length > 0
      || Object.keys(resolvedMeta.episodeTitles || {}).length > 0
    ),
  );

  const domAudDefaults = Array.isArray(domainRule?.defaultAudioLanguages) ? domainRule.defaultAudioLanguages : [];
  const domSubDefaults = Array.isArray(domainRule?.defaultSubtitleLanguages) ? domainRule.defaultSubtitleLanguages : [];
  const setAudDefaults = Array.isArray(settings?.defaultAudioLanguages) ? settings.defaultAudioLanguages : [];
  const setSubDefaults = Array.isArray(settings?.defaultSubtitleLanguages) ? settings.defaultSubtitleLanguages : [];
  const prefAud = (Array.isArray(domainRule?.preferredAudioLanguages) && domainRule.preferredAudioLanguages.length > 0)
    ? domainRule.preferredAudioLanguages
    : (settings?.preferences?.preferredAudioLanguages || []);

  // Video stream language precedence: domain default video -> preset -> global default video -> domain audio #1 -> global audio #1
  const videoLanguage = cleanTrackLang(domainRule?.defaultVideoLanguage)
    || cleanTrackLang(branch?.videoLanguage)
    || cleanTrackLang(settings?.defaultVideoLanguage)
    || cleanTrackLang(domAudDefaults[0])
    || cleanTrackLang(setAudDefaults[0])
    || '';

  // Filename resolution
  let filename = fallbackFilename;
  const customGlobalTpl = settings?.filenameTemplate && settings.filenameTemplate !== '{title}' ? settings.filenameTemplate : '';
  const defaultMetaTpl = hasRealMeta
    ? (isShow && metaCtx.season !== null && metaCtx.season !== undefined && metaCtx.season !== '' && metaCtx.episode !== null && metaCtx.episode !== undefined && metaCtx.episode !== ''
      ? '{show} - S{season:00}E{episode:00}.{ext}'
      : '{name} ({year:0000}).{ext}')
    : '';
  const activeFnTpl = domainRule?.filenameTemplate || branch?.filename || customGlobalTpl || defaultMetaTpl;
  if (activeFnTpl) {
    const fn = renderTemplate(activeFnTpl, metaCtx, { forFilename: true });
    if (fn) filename = fn;
  }

  const primaryLang = cleanTrackLang(domAudDefaults[0])
    || videoLanguage
    || cleanTrackLang(branch?.audioRules?.[0]?.language)
    || cleanTrackLang(audioTracks[0]?.language)
    || cleanTrackLang(setAudDefaults[0])
    || '';

  // Container title
  let containerTitle = filename;
  if (branch?.containerTitle) {
    const ct = renderTemplate(branch.containerTitle, metaCtx, { forFilename: false });
    if (ct) containerTitle = ct;
  } else if (hasRealMeta) {
    if (isShow) {
      const showLoc = primaryLang ? `{showname:${primaryLang}}` : '{showname}';
      const epLoc = primaryLang ? `{episodename:${primaryLang}}` : '{episodename}';
      const ct = renderTemplate(`${showLoc} - S{season:00}E{episode:00} - ${epLoc}`, metaCtx, { forFilename: false });
      if (ct) containerTitle = ct;
    } else {
      const nameLoc = primaryLang ? `{name:${primaryLang}}` : '{name}';
      const ct = renderTemplate(`${nameLoc} ({year:0000})`, metaCtx, { forFilename: false });
      if (ct) containerTitle = ct;
    }
  }

  // Video stream title
  let videoTitle = settings?.defaultVideoTitle ?? '';
  if (branch?.videoTitle) {
    videoTitle = renderTemplate(branch.videoTitle, metaCtx, { forFilename: false });
  } else if (!videoTitle && hasRealMeta) {
    if (isShow) {
      const showLoc = videoLanguage ? `{showname:${videoLanguage}}` : '{showname}';
      videoTitle = renderTemplate(`${showLoc} - S{season:00}E{episode:00}`, metaCtx, { forFilename: false });
    } else {
      videoTitle = buildLocalizedItemTitle(false, videoLanguage, metaCtx);
    }
  }

  // Audio tracks (separate HLS/DASH audio tracks)
  const aRules = Array.isArray(branch?.audioRules) ? branch.audioRules : [];
  const finalAudio = (Array.isArray(audioTracks) ? audioTracks : []).map((t, idx) => {
    const domLang = cleanTrackLang(domAudDefaults[idx]);
    const presetRule = aRules[idx] || null;
    const presetLang = cleanTrackLang(presetRule?.language);
    const manifestLang = cleanTrackLang(t?.language);
    const effectiveLang = domLang
      || presetLang
      || manifestLang
      || cleanTrackLang(setAudDefaults[idx])
      || cleanTrackLang(prefAud[idx])
      || '';

    const domOverrodePresetLang = Boolean(domLang && presetLang && domLang !== presetLang);
    let title = '';
    if (presetRule?.title && !domOverrodePresetLang) {
      title = renderTemplate(presetRule.title, metaCtx, { forFilename: false });
    } else if (hasRealMeta) {
      title = buildLocalizedItemTitle(isShow, effectiveLang, metaCtx);
    }
    if (!title) {
      const existing = t?.title || t?.name || '';
      title = isGenericStreamTitle(existing) ? '' : existing;
    }
    return {
      ...t,
      language: effectiveLang,
      title,
    };
  });

  // Muxed audio inside video stream (when there are no separate audio tracks)
  let videoAudioLanguage = '';
  let videoAudioTitle;
  if (finalAudio.length === 0) {
    const domLang0 = cleanTrackLang(domAudDefaults[0]);
    const presetRule0 = aRules[0] || null;
    const presetLang0 = cleanTrackLang(presetRule0?.language);
    videoAudioLanguage = domLang0
      || presetLang0
      || cleanTrackLang(setAudDefaults[0])
      || cleanTrackLang(prefAud[0])
      || videoLanguage
      || '';
    const domOverrodePresetLang = Boolean(domLang0 && presetLang0 && domLang0 !== presetLang0);
    if (presetRule0?.title && !domOverrodePresetLang) {
      videoAudioTitle = renderTemplate(presetRule0.title, metaCtx, { forFilename: false });
    } else if (hasRealMeta) {
      videoAudioTitle = buildLocalizedItemTitle(isShow, videoAudioLanguage, metaCtx);
    }
  }

  // Subtitle tracks
  const sRules = Array.isArray(branch?.subtitleRules) ? branch.subtitleRules : [];
  const finalSubs = (Array.isArray(subtitleTracks) ? subtitleTracks : []).map((t, idx) => {
    const domLang = cleanTrackLang(domSubDefaults[idx]);
    const presetRule = sRules[idx] || null;
    const presetLang = cleanTrackLang(presetRule?.language);
    const manifestLang = cleanTrackLang(t?.language);
    const effectiveLang = domLang
      || presetLang
      || manifestLang
      || cleanTrackLang(setSubDefaults[idx])
      || '';
    const domOverrodePresetLang = Boolean(domLang && presetLang && domLang !== presetLang);
    let title = '';
    if (presetRule?.title && !domOverrodePresetLang) {
      title = renderTemplate(presetRule.title, metaCtx, { forFilename: false });
    } else if (hasRealMeta && isGenericStreamTitle(t?.title || t?.name)) {
      title = buildLocalizedItemTitle(isShow, effectiveLang, metaCtx);
    } else {
      title = t?.title || t?.name || '';
    }
    return {
      ...t,
      language: effectiveLang,
      title,
    };
  });

  return {
    kind,
    filename,
    containerTitle,
    videoTitle,
    videoLanguage,
    videoAudioLanguage,
    videoAudioTitle,
    audioTracks: finalAudio,
    subtitleTracks: finalSubs,
  };
}
