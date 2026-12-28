import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PREFERENCES,
  pickPreferredVariant,
  pickPreferredTracks,
} from '../extension/src/domain/preferences.js';

test('pickPreferredVariant chooses highest-priority matching resolution then falls back to best available', () => {
  const variants = [
    { id: 'v2160', height: 2160, bandwidth: 15000000 },
    { id: 'v1080', height: 1080, bandwidth: 6000000 },
    { id: 'v720', height: 720, bandwidth: 2500000 },
  ];

  // Prefers 1080p first, then 720p
  assert.equal(
    pickPreferredVariant(variants, { preferredResolutions: ['1080p', '720p', '2160p'] }).id,
    'v1080',
  );
  // Prefers 4K when listed first
  assert.equal(
    pickPreferredVariant(variants, DEFAULT_PREFERENCES).id,
    'v2160',
  );
  // Falls back to highest available when none of preferred list exist
  assert.equal(
    pickPreferredVariant([{ id: 'v480', height: 480, bandwidth: 900000 }], { preferredResolutions: ['1080p'] }).id,
    'v480',
  );
});

test('pickPreferredTracks selects audio and subtitle tracks in ordered ISO 639-2 priority', () => {
  const audios = [
    { id: 'a_fr', language: 'fr', name: 'French' },
    { id: 'a_en', language: 'en-US', name: 'English' },
    { id: 'a_de', language: 'ger', name: 'German' },
  ];

  // Single preferred mode: picks German (first in preference order)
  const single = pickPreferredTracks(audios, ['deu', 'eng'], { selectAllMatching: false });
  assert.deepEqual(single.map((t) => t.id), ['a_de']);

  // Multi preferred mode: picks German + English in priority order, skips French
  const multi = pickPreferredTracks(audios, ['deu', 'eng'], { selectAllMatching: true });
  assert.deepEqual(multi.map((t) => t.id), ['a_de', 'a_en']);

  // Fallback when no preferred language matches -> first/default track
  const fallback = pickPreferredTracks(audios, ['jpn'], { selectAllMatching: false });
  assert.deepEqual(fallback.map((t) => t.id), ['a_fr']);
});
