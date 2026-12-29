import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPLATE_TOKENS,
  BUILTIN_TEMPLATE_PRESETS,
  renderTemplate,
  applyMediaPreset,
  tokenizeTemplate,
  getAutocompleteTokens,
} from '../extension/src/domain/templates.js';

test('renderTemplate resolves core, episode, localized and media tokens cleanly', () => {
  const ctx = {
    kind: 'show',
    name: 'Dexter',
    showname: 'Dexter',
    year: 2006,
    season: 4,
    episode: 1,
    episodename: 'Living the Dream',
    titles: { eng: 'Dexter', ger: 'Dexter', deu: 'Dexter' },
    episodeTitles: { eng: 'Living the Dream', ger: 'Ein Traum wird wahr', deu: 'Ein Traum wird wahr' },
    resolution: '1080p',
    vcodec: 'hevc',
    acodec: 'eac3',
    channels: '5.1',
    bitrate: '4800k',
    ext: 'mkv',
  };

  assert.equal(renderTemplate('{showname} - S{season:00}E{episode:00}.{ext}', ctx, { forFilename: true }), 'Dexter - S04E01');
  assert.equal(renderTemplate('{ger-episodename}', ctx), 'Ein Traum wird wahr');
  assert.equal(renderTemplate('{eng-episodename}', ctx), 'Living the Dream');
  assert.equal(renderTemplate('{showname} ({vcodec} · {acodec} {channels})', ctx), 'Dexter (hevc · eac3 5.1)');

  const movieCtx = {
    kind: 'movie',
    name: 'Die Hard',
    year: 1988,
    titles: { eng: 'Die Hard', ger: 'Stirb langsam', deu: 'Stirb langsam' },
    ext: 'mkv',
  };
  assert.equal(renderTemplate('{name} ({year}).{ext}', movieCtx, { forFilename: true }), 'Die Hard (1988)');
  assert.equal(renderTemplate('{ger-name}', movieCtx), 'Stirb langsam');
  assert.equal(renderTemplate('{eng-name}', movieCtx), 'Die Hard');
});

test('applyMediaPreset chooses movie vs show branch and populates video, audio and subtitle stream names and languages', () => {
  const bilingual = BUILTIN_TEMPLATE_PRESETS.find((p) => p.id === 'bilingual-de-en');
  assert.ok(bilingual, 'bilingual-de-en preset must exist');

  const movieOut = applyMediaPreset(bilingual, {
    kind: 'movie',
    name: 'Die Hard',
    year: 1988,
    titles: { eng: 'Die Hard', ger: 'Stirb langsam', deu: 'Stirb langsam' },
    container: 'mkv',
  }, { audioCount: 2, subtitleCount: 2 });

  assert.equal(movieOut.kind, 'movie');
  assert.equal(movieOut.filename, 'Die Hard (1988)');
  assert.equal(movieOut.videoTitle, 'Die Hard');
  assert.equal(movieOut.audioTracks[0].language, 'deu');
  assert.equal(movieOut.audioTracks[0].title, 'Stirb langsam');
  assert.equal(movieOut.audioTracks[1].language, 'eng');
  assert.equal(movieOut.audioTracks[1].title, 'Die Hard');

  const showOut = applyMediaPreset(bilingual, {
    kind: 'show',
    showname: 'Dexter',
    name: 'Dexter',
    season: 4,
    episode: 1,
    episodename: 'Living the Dream',
    episodeTitles: { eng: 'Living the Dream', ger: 'Ein Traum wird wahr', deu: 'Ein Traum wird wahr' },
    container: 'mkv',
  }, { audioCount: 2, subtitleCount: 1 });

  assert.equal(showOut.kind, 'show');
  assert.equal(showOut.filename, 'Dexter - S04E01');
  assert.equal(showOut.audioTracks[0].language, 'deu');
  assert.equal(showOut.audioTracks[0].title, 'Ein Traum wird wahr');
  assert.equal(showOut.audioTracks[1].language, 'eng');
  assert.equal(showOut.audioTracks[1].title, 'Living the Dream');
});

test('tokenizeTemplate colors known vs unknown tokens and getAutocompleteTokens suggests matching tokens at cursor', () => {
  assert.ok(TEMPLATE_TOKENS.length >= 15);
  const parts = tokenizeTemplate('{showname} - S{season:00}E{episode:00} {ger-episodename} {bogus}');
  const kinds = parts.filter((p) => p.type !== 'literal').map((p) => [p.raw, p.category]);
  assert.deepEqual(kinds, [
    ['{showname}', 'show'],
    ['{season:00}', 'show'],
    ['{episode:00}', 'show'],
    ['{ger-episodename}', 'localized'],
    ['{bogus}', 'invalid'],
  ]);

  const ac = getAutocompleteTokens('{showname} - {ger-', '{showname} - {ger-'.length);
  assert.ok(ac.active);
  assert.ok(ac.items.some((t) => t.token === '{ger-episodename}'));
  assert.ok(ac.items.some((t) => t.token === '{ger-name}'));
  assert.equal(getAutocompleteTokens('plain text', 5).active, false);
});
