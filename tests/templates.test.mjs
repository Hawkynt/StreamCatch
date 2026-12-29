import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEMPLATE_TOKENS,
  BUILTIN_TEMPLATE_PRESETS,
  renderTemplate,
  applyMediaPreset,
  resolveStreamMetadataPlan,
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

test('renderTemplate supports numeric :0000 formats and text :lang, :len, and :lang,len ellipsis modifiers', () => {
  const ctx = {
    kind: 'movie',
    name: 'Die Hard: With a Vengeance',
    year: 1995,
    season: 4,
    episode: 7,
    episodename: 'A Very Long Episode Title Here',
    titles: {
      eng: 'Die Hard: With a Vengeance',
      us: 'Die Hard with a Vengeance',
      ger: 'Stirb langsam: Jetzt erst recht',
      jpn: 'ダイ・ハード3',
    },
    episodeTitles: {
      eng: 'A Very Long Episode Title Here',
      ger: 'Ein sehr langer Episodentitel',
    },
    ext: 'mkv',
  };

  // Numeric format padding
  assert.equal(renderTemplate('{year:0000}', ctx), '1995');
  assert.equal(renderTemplate('{year:0000}', { ...ctx, year: 88 }), '0088');
  assert.equal(renderTemplate('S{season:00}E{episode:000}', ctx), 'S04E007');

  // Text language alias selector
  assert.equal(renderTemplate('{name:ger}', ctx), 'Stirb langsam: Jetzt erst recht');
  assert.equal(renderTemplate('{name:us}', ctx), 'Die Hard with a Vengeance');
  assert.equal(renderTemplate('{name:jp}', ctx), 'ダイ・ハード3');
  assert.equal(renderTemplate('{episodename:ger}', ctx), 'Ein sehr langer Episodentitel');

  // Text max-length truncation with ellipsis (…)
  const trunc15 = renderTemplate('{name:15}', ctx);
  assert.ok(trunc15.endsWith('…'), `expected ellipsis, got "${trunc15}"`);
  assert.ok(trunc15.length <= 15, `expected <= 15 chars, got ${trunc15.length}: "${trunc15}"`);
  assert.equal(renderTemplate('{name:50}', { name: 'Short Title' }), 'Short Title');

  // Combined language + length in either order
  const us15 = renderTemplate('{name:us,15}', ctx);
  assert.equal(us15, 'Die Hard with…');
  assert.ok(us15.length <= 15);
  const ger15 = renderTemplate('{name:ger,15}', ctx);
  assert.ok(ger15.startsWith('Stirb langsam'));
  assert.ok(ger15.endsWith('…'));
  assert.ok(ger15.length <= 15);
  assert.equal(renderTemplate('{name:15,us}', ctx), us15);

  // Tokenizer classifies valid modifier tokens and flags malformed modifiers
  const tokParts = tokenizeTemplate('{year:0000} {name:ger} {name:15} {name:us,15} {year:ger}');
  const tokMap = tokParts.filter((p) => p.type === 'token').map((p) => [p.raw, p.category]);
  assert.deepEqual(tokMap, [
    ['{year:0000}', 'core'],
    ['{name:ger}', 'localized'],
    ['{name:15}', 'core'],
    ['{name:us,15}', 'localized'],
    ['{year:ger}', 'invalid'],
  ]);

  // Context-aware autocomplete after ':' for numeric and text fields with live sample values
  const acYear = getAutocompleteTokens('{name} ({year:', '{name} ({year:'.length, ctx);
  assert.ok(acYear.active);
  assert.ok(acYear.items.some((i) => i.token === '{year:0000}'));

  const acText = getAutocompleteTokens('{name:', '{name:'.length, ctx);
  assert.ok(acText.active);
  assert.ok(acText.items.some((i) => i.token === '{name:ger}' && i.example === 'Stirb langsam: Jetzt erst recht'));
  assert.ok(acText.items.some((i) => i.token === '{name:us,15}' && i.example === 'Die Hard with…'));

  const acTextLen = getAutocompleteTokens('{name:us,', '{name:us,'.length, ctx);
  assert.ok(acTextLen.active);
  assert.ok(acTextLen.items.some((i) => i.token === '{name:us,15}' && i.example === 'Die Hard with…'));
});

test('resolveStreamMetadataPlan sets domain default audio/video languages and localized episode/movie stream titles automatically', () => {
  const dexterMeta = {
    ok: true,
    kind: 'show',
    name: 'Dexter',
    showname: 'Dexter',
    year: 2006,
    season: 4,
    episode: 1,
    episodename: 'Living the Dream',
    titles: { eng: 'Dexter', ger: 'Dexter', deu: 'Dexter' },
    episodeTitles: { eng: 'Living the Dream', ger: 'Ein Traum wird wahr', deu: 'Ein Traum wird wahr' },
    source: 'tvmaze',
  };

  // Even with NO preset selected, domain default languages force Audio #1 = deu & Video = deu,
  // and set Audio #1 stream title to the German episode title (replacing generic "default")!
  const plan = resolveStreamMetadataPlan({
    resolvedMeta: dexterMeta,
    preset: null,
    domainRule: {
      defaultVideoLanguage: 'deu',
      defaultAudioLanguages: ['deu', 'eng'],
    },
    settings: {},
    audioTracks: [
      { index: 0, name: 'default', language: '', title: 'default' },
      { index: 1, name: 'track 2', language: '', title: '' },
    ],
    subtitleTracks: [],
    fallbackFilename: 'Dexter S04E01',
    container: 'mkv',
  });

  assert.equal(plan.videoLanguage, 'deu');
  assert.equal(plan.filename, 'Dexter - S04E01');
  assert.equal(plan.videoTitle, 'Dexter - S04E01');
  assert.equal(plan.containerTitle, 'Dexter - S04E01 - Ein Traum wird wahr');
  assert.equal(plan.audioTracks[0].language, 'deu');
  assert.equal(plan.audioTracks[0].title, 'Ein Traum wird wahr');
  assert.equal(plan.audioTracks[1].language, 'eng');
  assert.equal(plan.audioTracks[1].title, 'Living the Dream');

  // Active global preset with {Showname} - S{season:00}E{episode:00} overrides fallback global filenameTemplate
  const presetPlan = resolveStreamMetadataPlan({
    resolvedMeta: { ...dexterMeta, season: 3, episode: 5 },
    preset: {
      id: 'user-custom',
      show: { filename: '{Showname} - S{season:00}E{episode:00}' },
      movie: { filename: '{name} ({year:0000})' },
    },
    domainRule: {},
    settings: { filenameTemplate: '{show} - S{season}E{episode:00}.{ext}' },
    audioTracks: [],
    subtitleTracks: [],
    fallbackFilename: 'Dexter 3x05',
    container: 'mkv',
  });
  assert.equal(presetPlan.filename, 'Dexter - S03E05');

  // Muxed-audio stream (no separate audioTracks) sets videoAudioLanguage & videoAudioTitle from domain language
  const muxedPlan = resolveStreamMetadataPlan({
    resolvedMeta: {
      ok: true,
      kind: 'movie',
      name: 'Die Hard',
      year: 1988,
      titles: { eng: 'Die Hard', ger: 'Stirb langsam', deu: 'Stirb langsam' },
    },
    preset: null,
    domainRule: { defaultAudioLanguages: ['deu'] },
    settings: {},
    audioTracks: [],
    subtitleTracks: [],
    fallbackFilename: 'Die Hard',
    container: 'mkv',
  });
  assert.equal(muxedPlan.videoLanguage, 'deu');
  assert.equal(muxedPlan.videoAudioLanguage, 'deu');
  assert.equal(muxedPlan.videoAudioTitle, 'Stirb langsam');
  assert.equal(muxedPlan.videoTitle, 'Stirb langsam');
  assert.equal(muxedPlan.containerTitle, 'Stirb langsam (1988)');

  // Domain default language overrides an untagged/generic preset or manifest language and renders title in that language
  const enDomainPlan = resolveStreamMetadataPlan({
    resolvedMeta: dexterMeta,
    preset: BUILTIN_TEMPLATE_PRESETS.find((p) => p.id === 'bilingual-de-en'),
    domainRule: {
      defaultVideoLanguage: 'eng',
      defaultAudioLanguages: ['eng'],
    },
    settings: {},
    audioTracks: [{ index: 0, name: 'default', language: 'und', title: 'default' }],
    subtitleTracks: [],
    fallbackFilename: 'Dexter S04E01',
    container: 'mkv',
  });
  assert.equal(enDomainPlan.videoLanguage, 'eng');
  assert.equal(enDomainPlan.audioTracks[0].language, 'eng');
  assert.equal(enDomainPlan.audioTracks[0].title, 'Living the Dream');
});
