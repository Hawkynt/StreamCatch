// ISO 639-2/T 3-letter language catalog with flags and normalization (spec §6, §9).

export const LANGUAGES = Object.freeze([
  { code: 'eng', iso1: 'en', aliases: [], flag: '🇬🇧', name: 'English' },
  { code: 'deu', iso1: 'de', aliases: ['ger'], flag: '🇩🇪', name: 'Deutsch' },
  { code: 'fra', iso1: 'fr', aliases: ['fre'], flag: '🇫🇷', name: 'Français' },
  { code: 'spa', iso1: 'es', aliases: [], flag: '🇪🇸', name: 'Español' },
  { code: 'ita', iso1: 'it', aliases: [], flag: '🇮🇹', name: 'Italiano' },
  { code: 'por', iso1: 'pt', aliases: [], flag: '🇵🇹', name: 'Português' },
  { code: 'nld', iso1: 'nl', aliases: ['dut'], flag: '🇳🇱', name: 'Nederlands' },
  { code: 'pol', iso1: 'pl', aliases: [], flag: '🇵🇱', name: 'Polski' },
  { code: 'rus', iso1: 'ru', aliases: [], flag: '🇷🇺', name: 'Русский' },
  { code: 'ukr', iso1: 'uk', aliases: [], flag: '🇺🇦', name: 'Українська' },
  { code: 'tur', iso1: 'tr', aliases: [], flag: '🇹🇷', name: 'Türkçe' },
  { code: 'ara', iso1: 'ar', aliases: [], flag: '🇸🇦', name: 'العربية' },
  { code: 'hin', iso1: 'hi', aliases: [], flag: '🇮🇳', name: 'हिन्दी' },
  { code: 'jpn', iso1: 'ja', aliases: [], flag: '🇯🇵', name: '日本語' },
  { code: 'kor', iso1: 'ko', aliases: [], flag: '🇰🇷', name: '한국어' },
  { code: 'zho', iso1: 'zh', aliases: ['chi'], flag: '🇨🇳', name: '中文' },
  { code: 'ces', iso1: 'cs', aliases: ['cze'], flag: '🇨🇿', name: 'Čeština' },
  { code: 'swe', iso1: 'sv', aliases: [], flag: '🇸🇪', name: 'Svenska' },
  { code: 'nor', iso1: 'no', aliases: ['nob', 'nno'], flag: '🇳🇴', name: 'Norsk' },
  { code: 'dan', iso1: 'da', aliases: [], flag: '🇩🇰', name: 'Dansk' },
  { code: 'fin', iso1: 'fi', aliases: [], flag: '🇫🇮', name: 'Suomi' },
  { code: 'ell', iso1: 'el', aliases: ['gre'], flag: '🇬🇷', name: 'Ελληνικά' },
  { code: 'heb', iso1: 'he', aliases: [], flag: '🇮🇱', name: 'עברית' },
  { code: 'hun', iso1: 'hu', aliases: [], flag: '🇭🇺', name: 'Magyar' },
  { code: 'ron', iso1: 'ro', aliases: ['rum'], flag: '🇷🇴', name: 'Română' },
  { code: 'vie', iso1: 'vi', aliases: [], flag: '🇻🇳', name: 'Tiếng Việt' },
  { code: 'tha', iso1: 'th', aliases: [], flag: '🇹🇭', name: 'ไทย' },
  { code: 'ind', iso1: 'id', aliases: [], flag: '🇮🇩', name: 'Bahasa Indonesia' },
]);

const LOOKUP = new Map();
for (const lang of LANGUAGES) {
  LOOKUP.set(lang.code, lang);
  LOOKUP.set(lang.iso1, lang);
  for (const a of lang.aliases) LOOKUP.set(a, lang);
}

export function findLanguage(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const primary = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (!primary || primary === 'und' || primary === 'unknown' || primary === 'none') return null;
  return LOOKUP.get(primary) || null;
}

export function normalizeIso639(raw) {
  const hit = findLanguage(raw);
  if (hit) return hit.code;
  const primary = String(raw || '').trim().toLowerCase().split(/[-_]/)[0];
  if (!primary || primary === 'und' || primary === 'unknown' || primary === 'none') return '';
  return /^[a-z]{3}$/.test(primary) ? primary : '';
}

export function formatLanguageOption(lang) {
  if (!lang) return '🌐 UND — Select language…';
  return `${lang.flag} ${lang.code.toUpperCase()} — ${lang.name}`;
}
