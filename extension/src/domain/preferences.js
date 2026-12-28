// Ordered resolution and ISO 639-2 language preferences (spec §5.4).
import { normalizeIso639 } from './languages.js';

export const DEFAULT_PREFERENCES = Object.freeze({
  preferredResolutions: ['2160p', '1080p', '720p', '480p'],
  preferredAudioLanguages: ['deu', 'eng'],
  preferredSubtitleLanguages: ['deu', 'eng'],
  selectAllPreferredAudio: true,
  selectAllPreferredSubtitles: true,
});

function parseHeightToken(token) {
  const m = /(\d{3,4})/.exec(String(token || ''));
  return m ? parseInt(m[1], 10) : 0;
}

export function pickPreferredVariant(variants, prefs = DEFAULT_PREFERENCES) {
  if (!Array.isArray(variants) || variants.length === 0) return null;
  const order = Array.isArray(prefs?.preferredResolutions) && prefs.preferredResolutions.length > 0
    ? prefs.preferredResolutions
    : DEFAULT_PREFERENCES.preferredResolutions;

  for (const resTok of order) {
    const targetHeight = parseHeightToken(resTok);
    if (!targetHeight) continue;
    const matches = variants.filter((v) => Number(v.height) === targetHeight);
    if (matches.length > 0) {
      return matches.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    }
  }

  return [...variants].sort((a, b) => ((b.height || 0) - (a.height || 0)) || ((b.bandwidth || 0) - (a.bandwidth || 0)))[0];
}

export function pickPreferredTracks(tracks, preferredLangs = [], { selectAllMatching = true } = {}) {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const normOrder = (preferredLangs || []).map((l) => normalizeIso639(l)).filter(Boolean);
  if (normOrder.length === 0) return selectAllMatching ? [...tracks] : [tracks[0]];

  const picked = [];
  const used = new Set();
  for (const code of normOrder) {
    for (let i = 0; i < tracks.length; i++) {
      if (used.has(i)) continue;
      if (normalizeIso639(tracks[i]?.language) === code) {
        picked.push(tracks[i]);
        used.add(i);
        if (!selectAllMatching) return picked;
      }
    }
  }

  if (picked.length > 0) return picked;
  const def = tracks.find((t) => t?.default);
  return [def || tracks[0]];
}
