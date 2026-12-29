import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_JSONLD_PLUGIN_META,
  PLUGIN_STARTER_TEMPLATE,
  DEFAULT_CATALOG_PREFERENCES,
  extractPluginMetadata,
  matchUrlPattern,
  findMatchingPlugins,
  normalizeCatalog,
  normalizeCatalogPreferences,
  pickPreferredEpisodeChoice,
  preselectCatalogEpisodes,
  discoverJsonLdCatalog,
  normalizeResolveResult,
  sanitizeUserPlugins,
} from '../extension/src/domain/plugins.js';

test('extractPluginMetadata parses export default fields and userscript comments', () => {
  const meta = extractPluginMetadata(PLUGIN_STARTER_TEMPLATE);
  assert.equal(meta.ok, true);
  assert.equal(meta.id, 'example-catalog');
  assert.equal(meta.name, 'Example Media Catalog');
  assert.ok(meta.matches.includes('*://*.example.org/*'));
  assert.equal(meta.hasDiscover, true);
  assert.equal(meta.hasResolve, true);

  const commentBased = extractPluginMetadata(`
    // @id my-site
    // @name My Site Provider
    // @version 2.1.0
    // @match *://videos.example.net/*
    // @match https://archive.example.net/shows/*
    async function discover(ctx) { return { kind: 'movie', title: ctx.title, episodes: [] }; }
  `);
  assert.equal(commentBased.ok, true);
  assert.equal(commentBased.id, 'my-site');
  assert.equal(commentBased.name, 'My Site Provider');
  assert.equal(commentBased.version, '2.1.0');
  assert.deepEqual(commentBased.matches, ['*://videos.example.net/*', 'https://archive.example.net/shows/*']);

  const invalid = extractPluginMetadata('const x = 1;');
  assert.equal(invalid.ok, false);
});

test('matchUrlPattern and findMatchingPlugins match wildcards, host globs, and regex patterns', () => {
  assert.equal(matchUrlPattern('https://sub.example.org/show/1', '*://*.example.org/*'), true);
  assert.equal(matchUrlPattern('https://example.org/show/1', '*://*.example.org/*'), true);
  assert.equal(matchUrlPattern('https://other.net/show/1', '*://*.example.org/*'), false);
  assert.equal(matchUrlPattern('https://media.example.net/watch/42', '*.example.net'), true);
  assert.equal(matchUrlPattern('https://example.org/series/dexter', '/\\/series\\/[a-z]+/i'), true);

  const plugins = [
    { id: 'p1', name: 'P1', enabled: true, matches: ['*://*.example.org/*'], code: 'export default { discover() {} }' },
    { id: 'p2', name: 'P2', enabled: false, matches: ['*://*.example.org/*'], code: 'export default { discover() {} }' },
    { id: 'p3', name: 'P3', enabled: true, matches: ['*://other.net/*'], code: 'export default { discover() {} }' },
  ];
  const matched = findMatchingPlugins('https://video.example.org/shows/1', plugins, { includeBuiltin: true });
  assert.equal(matched.length, 2);
  assert.equal(matched[0].id, 'p1');
  assert.equal(matched[1].id, BUILTIN_JSONLD_PLUGIN_META.id);
});

test('normalizeCatalog normalizes seasons, flat episodes, ISO languages, hosters, and relative URLs', () => {
  const cat = normalizeCatalog({
    kind: 'series',
    title: 'Northern Lights',
    year: '2024',
    posterUrl: '/posters/nl.jpg',
    seasons: [
      {
        season: 2,
        episodes: [
          {
            episode: 2,
            title: 'Equinox',
            url: '/watch/s2e2',
            languages: ['de', 'en'],
            resolutions: ['720p', '1080p'],
            hosters: [
              { name: 'Mirror B', url: '/cdn/b.m3u8', language: 'en', resolution: '720p' },
              { name: 'Mirror A', url: '/cdn/a.m3u8', language: 'de', resolution: '1080p' },
            ],
          },
          {
            episode: 1,
            title: 'Solstice',
            url: '/watch/s2e1',
            hosters: [{ name: 'Mirror A', url: '/cdn/s2e1.m3u8', language: 'ger', resolution: '1080p' }],
          },
        ],
      },
    ],
  }, { baseUrl: 'https://video.example.org/show/northern-lights' });

  assert.equal(cat.kind, 'series');
  assert.equal(cat.title, 'Northern Lights');
  assert.equal(cat.year, 2024);
  assert.equal(cat.posterUrl, 'https://video.example.org/posters/nl.jpg');
  assert.equal(cat.totalEpisodes, 2);
  assert.equal(cat.seasons[0].episodes[0].episode, 1);
  assert.equal(cat.seasons[0].episodes[0].code, 'S02E01');
  assert.deepEqual(cat.seasons[0].episodes[0].languages, ['deu']);
  assert.equal(cat.seasons[0].episodes[1].url, 'https://video.example.org/watch/s2e2');
  assert.deepEqual(cat.seasons[0].episodes[1].languages, ['deu', 'eng']);
  assert.equal(cat.seasons[0].episodes[1].hosters[0].url, 'https://video.example.org/cdn/b.m3u8');

  // Flat items array collapses into a single default group
  const movie = normalizeCatalog({
    kind: 'movie',
    title: 'Alpine Winter',
    items: [{ title: 'Full Movie', url: 'https://cdn.example.org/alpine.mp4', resolution: '2160p', language: 'en' }],
  });
  assert.equal(movie.totalEpisodes, 1);
  assert.equal(movie.seasons.length, 1);
  assert.deepEqual(movie.seasons[0].episodes[0].languages, ['eng']);
  assert.deepEqual(movie.seasons[0].episodes[0].resolutions, ['2160p']);
});

test('pickPreferredEpisodeChoice orders and selects hoster/language/resolution by user preferences', () => {
  const episode = {
    id: 's01e01',
    languages: ['eng', 'deu'],
    resolutions: ['720p', '1080p'],
    hosters: [
      { id: 'h1', name: 'SlowHost', url: 'https://slow.example/1.m3u8', language: 'eng', resolution: '720p' },
      { id: 'h2', name: 'FastCDN', url: 'https://fast.example/2.m3u8', language: 'deu', resolution: '1080p' },
      { id: 'h3', name: 'FastCDN', url: 'https://fast.example/3.m3u8', language: 'eng', resolution: '1080p' },
    ],
  };
  const pick = pickPreferredEpisodeChoice(episode, {
    preferredAudioLanguages: ['deu', 'eng'],
    preferredResolutions: ['1080p', '720p'],
    preferredHosters: ['FastCDN'],
  });
  assert.equal(pick.hoster.id, 'h2');
  assert.equal(pick.language, 'deu');
  assert.equal(pick.resolution, '1080p');
  assert.equal(pick.orderedHosters[0].id, 'h2');
});

test('discoverJsonLdCatalog extracts Schema.org TVSeries seasons and episodes without DOM', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "TVSeries",
        "name": "Open Science",
        "image": "https://media.example.org/poster.jpg",
        "datePublished": "2023-05-01",
        "containsSeason": [
          {
            "@type": "TVSeason",
            "seasonNumber": 1,
            "episode": [
              {
                "@type": "TVEpisode",
                "episodeNumber": 1,
                "name": "Quantum Basics",
                "url": "/watch/s1e1",
                "inLanguage": "en",
                "video": {
                  "@type": "VideoObject",
                  "contentUrl": "https://cdn.example.org/s1e1/master.m3u8",
                  "duration": "PT42M10S"
                }
              },
              {
                "@type": "TVEpisode",
                "episodeNumber": 2,
                "name": "Wave Mechanics",
                "url": "/watch/s1e2",
                "inLanguage": "de"
              }
            ]
          }
        ]
      }
      </script>
    </head><body></body></html>
  `;
  const cat = discoverJsonLdCatalog(html, { url: 'https://media.example.org/shows/open-science' });
  assert.equal(cat.kind, 'series');
  assert.equal(cat.title, 'Open Science');
  assert.equal(cat.year, 2023);
  assert.equal(cat.totalEpisodes, 2);
  assert.equal(cat.seasons[0].episodes[0].code, 'S01E01');
  assert.equal(cat.seasons[0].episodes[0].durationSeconds, 2530);
  assert.equal(cat.seasons[0].episodes[0].hosters[0].url, 'https://cdn.example.org/s1e1/master.m3u8');
  assert.equal(cat.seasons[0].episodes[0].hosters[0].streamType, 'hls');
  assert.equal(cat.seasons[0].episodes[1].url, 'https://media.example.org/watch/s1e2');
});

test('normalizeResolveResult and sanitizeUserPlugins reject unsafe protocols and invalid plugins', () => {
  const res = normalizeResolveResult(
    { streamUrl: '/streams/ep1.m3u8', headers: { Referer: 'https://video.example.org/ep1' } },
    { id: 'e1', title: 'Pilot', url: 'https://video.example.org/ep1' },
    { language: 'deu' },
    { baseUrl: 'https://video.example.org/ep1' },
  );
  assert.equal(res.streamUrl, 'https://video.example.org/streams/ep1.m3u8');
  assert.equal(res.streamType, 'hls');

  const blocked = normalizeResolveResult(
    { streamUrl: 'file:///etc/passwd' },
    { id: 'e1', title: 'Bad' },
    {},
    { baseUrl: 'https://video.example.org/' },
  );
  assert.equal(blocked.streamUrl, '');

  const clean = sanitizeUserPlugins([
    { id: 'ok-1', name: 'OK Plugin', matches: ['*://*.example.org/*'], code: 'export default { discover() {} }', enabled: true },
    { id: 'bad-empty', name: 'No Code', matches: ['*://*.example.org/*'], code: '' },
    { id: 'ok-1', name: 'Duplicate ID', matches: ['*://*.example.org/*'], code: 'export default { discover() {} }' },
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].id, 'ok-1');
  assert.equal(clean[0].enabled, true);
});

test('priorityOrder resolves (Hoster B, 1080p) vs (Hoster A, 720p) deterministically', () => {
  const episode = {
    id: 's03e02',
    languages: ['deu'],
    resolutions: ['1080p', '720p'],
    hosters: [
      { id: 'b1080', name: 'Hoster B', url: 'https://hostb.example/ep2.m3u8', language: 'deu', resolution: '1080p' },
      { id: 'a720', name: 'Hoster A', url: 'https://hosta.example/ep2.m3u8', language: 'deu', resolution: '720p' },
    ],
  };

  // Quality prioritized over hoster -> picks Hoster B (1080p)
  const qualityFirst = pickPreferredEpisodeChoice(episode, {
    priorityOrder: ['language', 'resolution', 'hoster'],
    preferredLanguages: ['deu'],
    preferredResolutions: ['1080p', '720p'],
    preferredHosters: ['Hoster A', 'Hoster B'],
  });
  assert.equal(qualityFirst.hoster.id, 'b1080');
  assert.equal(qualityFirst.matchedTier, 'fallback');

  // Hoster prioritized over quality -> picks Hoster A (720p)
  const hosterFirst = pickPreferredEpisodeChoice(episode, {
    priorityOrder: ['language', 'hoster', 'resolution'],
    preferredLanguages: ['deu'],
    preferredResolutions: ['1080p', '720p'],
    preferredHosters: ['Hoster A', 'Hoster B'],
  });
  assert.equal(hosterFirst.hoster.id, 'a720');
  assert.equal(hosterFirst.matchedTier, 'fallback');
});

test('ordered comboRules cascade top-to-bottom and preselectCatalogEpisodes separates exact vs fallback picks', () => {
  const prefs = normalizeCatalogPreferences({
    priorityOrder: ['language', 'resolution', 'hoster'],
    preferredLanguages: ['deu', 'eng'],
    preferredResolutions: ['1080p', '720p'],
    preferredHosters: ['Hoster A', 'Hoster B'],
    comboRules: [
      { language: 'deu', resolution: '1080p', hoster: 'Hoster A' },
      { language: 'deu', resolution: '720p', hoster: 'Hoster A' },
      { language: 'deu', resolution: '1080p', hoster: 'Hoster B' },
    ],
  });

  const episodes = [
    {
      id: 's03e01',
      languages: ['deu'],
      resolutions: ['1080p'],
      hosters: [
        { id: 'a1080', name: 'Hoster A', url: 'https://a.example/1.m3u8', language: 'deu', resolution: '1080p' },
      ],
    },
    {
      id: 's03e02',
      languages: ['deu'],
      resolutions: ['1080p', '720p'],
      hosters: [
        { id: 'b1080', name: 'Hoster B', url: 'https://b.example/2.m3u8', language: 'deu', resolution: '1080p' },
        { id: 'a720', name: 'Hoster A', url: 'https://a.example/2.m3u8', language: 'deu', resolution: '720p' },
      ],
    },
    {
      id: 's03e03',
      languages: ['eng'],
      resolutions: ['720p'],
      hosters: [
        { id: 'b720en', name: 'Hoster B', url: 'https://b.example/3.m3u8', language: 'eng', resolution: '720p' },
      ],
    },
  ];

  // Because comboRules[1] puts (deu, 720p, Hoster A) ahead of comboRules[2] (deu, 1080p, Hoster B), s03e02 picks a720!
  const withFallbacks = preselectCatalogEpisodes(episodes, prefs, { includeFallbacks: true });
  assert.deepEqual(withFallbacks.selectedIds, ['s03e01', 's03e02', 's03e03']);
  assert.equal(withFallbacks.picks.s03e01.matchedTier, 'exact');
  assert.equal(withFallbacks.picks.s03e01.matchedRuleIndex, 0);
  assert.equal(withFallbacks.picks.s03e02.hoster.id, 'a720');
  assert.equal(withFallbacks.picks.s03e02.matchedRuleIndex, 1);
  assert.equal(withFallbacks.picks.s03e02.matchedTier, 'fallback');
  assert.equal(withFallbacks.picks.s03e03.hoster.id, 'b720en');
  assert.equal(withFallbacks.picks.s03e03.matchedRuleIndex, -1);
  assert.equal(withFallbacks.picks.s03e03.matchedTier, 'fallback');

  const exactOnly = preselectCatalogEpisodes(episodes, prefs, { includeFallbacks: false });
  assert.deepEqual(exactOnly.selectedIds, ['s03e01']);
  assert.ok(DEFAULT_CATALOG_PREFERENCES.priorityOrder.includes('hoster'));
});
