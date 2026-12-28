import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LANGUAGES,
  normalizeIso639,
  findLanguage,
  formatLanguageOption,
} from '../extension/src/domain/languages.js';

test('normalizeIso639 converts ISO 639-1, 639-2/B, locales and 639-2/T to canonical 3-letter ISO codes', () => {
  assert.equal(normalizeIso639('en'), 'eng');
  assert.equal(normalizeIso639('en-US'), 'eng');
  assert.equal(normalizeIso639('de'), 'deu');
  assert.equal(normalizeIso639('ger'), 'deu');
  assert.equal(normalizeIso639('de-AT'), 'deu');
  assert.equal(normalizeIso639('fre'), 'fra');
  assert.equal(normalizeIso639('ja'), 'jpn');
  assert.equal(normalizeIso639('jpn'), 'jpn');
  assert.equal(normalizeIso639('es-419'), 'spa');
  assert.equal(normalizeIso639('und'), '');
  assert.equal(normalizeIso639(''), '');
  assert.equal(normalizeIso639(null), '');
});

test('LANGUAGES entries include flag, 3-letter code and readable name', () => {
  assert.ok(LANGUAGES.length >= 20);
  const de = findLanguage('de');
  assert.equal(de.code, 'deu');
  assert.equal(de.flag, '🇩🇪');
  assert.equal(formatLanguageOption(de), '🇩🇪 DEU — Deutsch');

  const en = findLanguage('eng');
  assert.equal(en.code, 'eng');
  assert.equal(en.flag, '🇬🇧');
  assert.equal(formatLanguageOption(en), '🇬🇧 ENG — English');
});
