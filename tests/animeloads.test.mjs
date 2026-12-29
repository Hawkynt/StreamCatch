import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAnimeLoadsUrl,
  parseAnimeLoadsPageUrl,
  parseSeriesName,
  decodeRowEnc,
  parseDownloadGroups,
  rankEpisodeRows,
  buildEpisodeFilename,
  discoverAnimeLoadsCatalog,
  resolveAnimeLoadsEpisode,
} from '../extension/src/domain/animeloads.js';

// Mock plugin context: routes are [urlFragment, response] pairs; strings are HTML pages,
// objects are { ok?, status?, url?, text, contentType? }, functions receive (url, body, opts).
function alMockCtx(url, routes, calls = []) {
  return {
    url,
    async fetchText(u, opts) {
      const key = String(u);
      const body = String(opts?.body || '');
      calls.push({ url: key, body, opts: opts || {} });
      for (const [pat, res] of routes) {
        if (!key.includes(pat)) continue;
        if (typeof res === 'function') return res(key, body);
        if (typeof res === 'string') return { ok: true, status: 200, url: key, text: res, contentType: 'text/html; charset=UTF-8' };
        return {
          ok: res.ok !== false,
          status: res.status ?? 200,
          url: res.url || key,
          text: res.text ?? '',
          contentType: res.contentType || 'text/html',
        };
      }
      return { ok: true, status: 200, url: key, text: '', contentType: 'text/html' };
    },
  };
}

// Trimmed live fixture captured from https://www.anime-loads.org/media/one-piece
// (group 1: Japanese audio + German subs, group 2: German dub + English subs).
const SERIES_HTML = `<html><head>
<title>One Piece (1999, Anime Series)</title>
<meta property="og:title" content="One Piece (1999, Anime Series)" />
</head><body>
<h1>One Piece <span class="pageheader-loader"></span></h1>
<div id="details" class="row">
  <div role="tabpanel" class="tab-pane fade" id="downloads">
    <div class="row">
      <div class="col-sm-3">
        <ul class="nav nav-pills nav-stacked">
          <li role="presentation" class="active">
            <a href="#download_1" aria-controls="download_1" role="tab" data-toggle="pill">
              <i class="fas fa-fw fa-cloud-download-alt"></i> Episode 0001-1180 Tanuki/DRiFTKiNG: 720p<br><i class="fas fa-fw fa-cloud-download-alt invisible"></i> <i class="fas fa-fw fa-volume-up"></i> <i class="flag flag-jp" data-toggle="tooltip" title="Sprache: Japanisch"></i> | <i class="fas fa-fw fa-closed-captioning"></i> <i class="flag flag-de" data-toggle="tooltip" title="Untertitel: Deutsch"></i>
            </a>
          </li>
          <li role="presentation">
            <a href="#download_2" aria-controls="download_2" role="tab" data-toggle="pill">
              <i class="fas fa-fw fa-cloud-download-alt"></i> Episode 001-130 ZeroToHero: 1080p<br><i class="fas fa-fw fa-cloud-download-alt invisible"></i> <i class="fas fa-fw fa-volume-up"></i> <i class="flag flag-de" data-toggle="tooltip" title="Sprache: Deutsch"></i> | <i class="fas fa-fw fa-closed-captioning"></i> <i class="flag flag-en" data-toggle="tooltip" title="Untertitel: English"></i>
            </a>
          </li>
        </ul>
      </div>
      <div class="col-sm-9">
        <div class="tab-content">
          <div role="tabpanel" class="tab-pane fade in active" id="download_1">
            <table class="table">
              <tbody>
                <tr><th class="one-width no-wrap"><i class="fas fa-fw fa-desktop"></i> Resolution</th><td>1280x720</td></tr>
                <tr><th class="one-width no-wraph"><i class="fas fa-fw fa-file"></i> Typ</th><td>MKV</td></tr>
                <tr><th class="one-width no-wrap"><i class="fas fa-fw fa-key"></i> Password</th><td class="password">www.anime-loads.org</td></tr>
              </tbody>
            </table>
            <div id="downloads_episodes_1" class="episodes">
              <div class="list-group panel">
                <a href="#downloads_episodes_1_cnl" data-loop="cnl" data-toggle="collapse" data-parent="#downloads_episodes_1" aria-expanded="false" aria-controls="downloads_episodes_1_cnl" class="list-group-item">
                  <span><i class="hoster-icon hoster-jdownloader"></i> <strong>Click'n'Load all episodes!</strong></span>
                  <div class="episodes_hoster">
                    <span class="label"><i class="hoster-icon hoster-ddownload"></i></span>
                    <span class="label"><i class="hoster-icon hoster-rapidgator"></i></span>
                    <span class="fas fa-fw fa-chevron-down chevron"></span>
                  </div>
                </a>
                <div id="downloads_episodes_1_cnl" data-enc="WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwiY25sIl0=" class="collapse links" role="tabpanel">
                  <div class="captcha"><div class="captcha-holder"></div></div>
                </div>
                <a href="#downloads_episodes_1_0" data-loop="0" data-toggle="collapse" data-parent="#downloads_episodes_1" aria-expanded="false" aria-controls="downloads_episodes_1_0" class="list-group-item">
                  <span><strong>0001</strong> Hier kommt Ruffy, der künftige König der Piraten!</span>
                  <div class="episodes_hoster">
                    <div class="episodes_history" data-loop="0" data-toggle="tooltip" title="Last Watched Episode"></div>
                    <span class="label"><i class="hoster-icon hoster-ddownload"></i></span>
                    <span class="label"><i class="hoster-icon hoster-rapidgator"></i></span>
                    <span class="fas fa-fw fa-chevron-down chevron"></span>
                  </div>
                </a>
                <div id="downloads_episodes_1_0" data-enc="WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwwXQ==" class="collapse links" role="tabpanel">
                  <div class="captcha"><div class="captcha-holder"></div></div>
                </div>
                <a href="#downloads_episodes_1_1" data-loop="1" data-toggle="collapse" data-parent="#downloads_episodes_1" aria-expanded="false" aria-controls="downloads_episodes_1_1" class="list-group-item">
                  <span><strong>0002</strong> Piratenjäger Lorenor Zorro</span>
                  <div class="episodes_hoster">
                    <div class="episodes_history" data-loop="1" data-toggle="tooltip" title="Last Watched Episode"></div>
                    <span class="label"><i class="hoster-icon hoster-rapidgator"></i></span>
                    <span class="fas fa-fw fa-chevron-down chevron"></span>
                  </div>
                </a>
                <div id="downloads_episodes_1_1" data-enc="WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwxXQ==" class="collapse links" role="tabpanel">
                  <div class="captcha"><div class="captcha-holder"></div></div>
                </div>
              </div>
            </div>
          </div>
          <div role="tabpanel" class="tab-pane fade" id="download_2">
            <table class="table">
              <tbody>
                <tr><th class="one-width no-wrap"><i class="fas fa-fw fa-desktop"></i> Resolution</th><td>1920x1080</td></tr>
                <tr><th class="one-width no-wraph"><i class="fas fa-fw fa-file"></i> Typ</th><td>MKV</td></tr>
                <tr><th class="one-width no-wrap"><i class="fas fa-fw fa-key"></i> Password</th><td class="password">www.anime-loads.org</td></tr>
              </tbody>
            </table>
            <div id="downloads_episodes_2" class="episodes">
              <div class="list-group panel">
                <a href="#downloads_episodes_2_0" data-loop="0" data-toggle="collapse" data-parent="#downloads_episodes_2" aria-expanded="false" aria-controls="downloads_episodes_2_0" class="list-group-item">
                  <span><strong>0001</strong> I'm Luffy! The Man Who's Gonna Be King of the Pirates!</span>
                  <div class="episodes_hoster">
                    <div class="episodes_history" data-loop="0" data-toggle="tooltip" title="Last Watched Episode"></div>
                    <span class="label"><i class="hoster-icon hoster-rapidgator"></i></span>
                    <span class="fas fa-fw fa-chevron-down chevron"></span>
                  </div>
                </a>
                <div id="downloads_episodes_2_0" data-enc="WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMiwwXQ==" class="collapse links" role="tabpanel">
                  <div class="captcha"><div class="captcha-holder"></div></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>
</body></html>`;

test('isAnimeLoadsUrl recognises anime-loads.org hosts only', () => {
  assert.equal(isAnimeLoadsUrl('https://www.anime-loads.org/media/one-piece'), true);
  assert.equal(isAnimeLoadsUrl('https://anime-loads.org/media/one-piece'), true);
  assert.equal(isAnimeLoadsUrl('https://serienstream.to/serie/arrow'), false);
  assert.equal(isAnimeLoadsUrl('not a url'), false);
});

test('parseAnimeLoadsPageUrl extracts the media slug', () => {
  assert.deepEqual(parseAnimeLoadsPageUrl('https://www.anime-loads.org/media/one-piece'), {
    slug: 'one-piece',
    kind: 'series',
    baseUrl: 'https://www.anime-loads.org/media/one-piece',
  });
  assert.equal(parseAnimeLoadsPageUrl('https://www.anime-loads.org/'), null);
  assert.equal(parseAnimeLoadsPageUrl('https://www.anime-loads.org/files/xyz'), null);
  assert.equal(parseAnimeLoadsPageUrl('https://serienstream.to/serie/arrow'), null);
});

test('parseSeriesName prefers h1 and strips the year suffix from titles', () => {
  assert.equal(parseSeriesName(SERIES_HTML, 'one-piece'), 'One Piece');
  assert.equal(parseSeriesName('<title>One Piece (1999, Anime Series)</title>', 'one-piece'), 'One Piece');
  assert.equal(parseSeriesName('<h1>Some Anime</h1><title>x (2020)</title>', 'some-anime'), 'Some Anime');
  assert.equal(parseSeriesName('', 'my-show'), 'My Show');
});

test('decodeRowEnc decodes live row and cnl encodings', () => {
  assert.deepEqual(decodeRowEnc('WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwwXQ=='), {
    contentKey: 'media',
    slug: 'one-piece',
    section: 'downloads',
    group: 1,
    row: 0,
  });
  assert.deepEqual(decodeRowEnc('WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwiY25sIl0='), {
    contentKey: 'media',
    slug: 'one-piece',
    section: 'downloads',
    group: 1,
    row: 'cnl',
  });
  assert.equal(decodeRowEnc('!!!!not base64!!!!'), null);
  assert.equal(decodeRowEnc('{"a":1}'), null);
});

test('parseDownloadGroups extracts groups, flags, metadata, rows and encodings', () => {
  const groups = parseDownloadGroups(SERIES_HTML);
  assert.equal(groups.length, 2);

  const g1 = groups[0];
  assert.equal(g1.group, 1);
  assert.equal(g1.label, 'Episode 0001-1180 Tanuki/DRiFTKiNG: 720p');
  assert.deepEqual(g1.audio, { label: 'Japanisch', code: 'jp' });
  assert.deepEqual(g1.subs, { label: 'Deutsch', code: 'de' });
  assert.equal(g1.resolution, '1280x720');
  assert.equal(g1.type, 'MKV');
  assert.equal(g1.password, 'www.anime-loads.org');

  // cnl row first, then episode rows in site order
  assert.equal(g1.rows.length, 3);
  assert.equal(g1.rows[0].row, 'cnl');
  assert.equal(g1.rows[0].episodeNum, null);
  assert.deepEqual(decodeRowEnc(g1.rows[0].enc).row, 'cnl');
  assert.deepEqual(g1.rows[0].hosters, ['ddownload', 'rapidgator']);

  assert.equal(g1.rows[1].row, 0);
  assert.equal(g1.rows[1].episodeNum, 1);
  assert.equal(g1.rows[1].title, 'Hier kommt Ruffy, der künftige König der Piraten!');
  assert.deepEqual(g1.rows[1].hosters, ['ddownload', 'rapidgator']);
  assert.deepEqual(decodeRowEnc(g1.rows[1].enc), {
    contentKey: 'media', slug: 'one-piece', section: 'downloads', group: 1, row: 0,
  });

  assert.equal(g1.rows[2].row, 1);
  assert.equal(g1.rows[2].episodeNum, 2);
  assert.equal(g1.rows[2].title, 'Piratenjäger Lorenor Zorro');
  assert.deepEqual(g1.rows[2].hosters, ['rapidgator']);

  const g2 = groups[1];
  assert.equal(g2.group, 2);
  assert.equal(g2.label, 'Episode 001-130 ZeroToHero: 1080p');
  assert.deepEqual(g2.audio, { label: 'Deutsch', code: 'de' });
  assert.deepEqual(g2.subs, { label: 'English', code: 'en' });
  assert.equal(g2.rows.length, 1);
  assert.equal(g2.rows[0].episodeNum, 1);
  assert.equal(g2.rows[0].title, "I'm Luffy! The Man Who's Gonna Be King of the Pirates!");
});

test('parseDownloadGroups returns [] for pages without download groups', () => {
  assert.deepEqual(parseDownloadGroups('<html><body>nothing here</body></html>'), []);
  assert.deepEqual(parseDownloadGroups(''), []);
});

test('rankEpisodeRows filters by episode number and ranks by preferred subs', () => {
  const groups = parseDownloadGroups(SERIES_HTML);

  const all = rankEpisodeRows(groups, { episodeNum: 1 });
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((c) => c.group), [1, 2]); // site order without preference

  const preferred = rankEpisodeRows(groups, { episodeNum: 1, preferSubs: 'englisch' });
  assert.deepEqual(preferred.map((c) => c.group), [2, 1]); // English subs first

  const deutsch = rankEpisodeRows(groups, { episodeNum: 1, preferSubs: 'deutsch' });
  assert.equal(deutsch.length, 2);
  assert.deepEqual(deutsch.map((c) => c.group), [1, 2]); // stable: group 1 has DE subs

  const ep2 = rankEpisodeRows(groups, { episodeNum: 2 });
  assert.equal(ep2.length, 1);
  assert.equal(ep2[0].group, 1);
  assert.equal(ep2[0].title, 'Piratenjäger Lorenor Zorro');

  // every episode row across groups when no number is given
  assert.equal(rankEpisodeRows(groups, {}).length, 3);
  // cnl rows never appear as candidates
  assert.ok(rankEpisodeRows(groups, {}).every((c) => c.row !== 'cnl'));
  // candidates carry group context for the UI
  assert.equal(deutsch[0].groupLabel, 'Episode 0001-1180 Tanuki/DRiFTKiNG: 720p');
  assert.deepEqual(deutsch[0].subs, { label: 'Deutsch', code: 'de' });
});

test('buildEpisodeFilename produces a padded, safe anime filename', () => {
  assert.equal(
    buildEpisodeFilename({ seriesName: 'One Piece', episodeNum: 1, title: 'Hier kommt Ruffy' }),
    'One Piece 0001 Hier kommt Ruffy',
  );
  assert.equal(buildEpisodeFilename({ seriesName: 'One Piece', episodeNum: 42 }), 'One Piece 0042');
  assert.equal(buildEpisodeFilename({ seriesName: 'X/Y', episodeNum: 7, title: 'a:b' }), 'X-Y 0007 a-b');
});
// ---- Plugin driver tests (mock ctx, no network) ----

const EPISODE_URL = 'https://www.anime-loads.org/media/one-piece';
const ROW_ENC = 'WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwwXQ==';

test('discoverAnimeLoadsCatalog merges groups into per-episode hoster choices', () => {
  const catalog = discoverAnimeLoadsCatalog(SERIES_HTML, { url: EPISODE_URL });
  assert.equal(catalog.kind, 'series');
  assert.equal(catalog.title, 'One Piece');
  assert.equal(catalog.seasons.length, 1);
  assert.equal(catalog.seasons[0].season, 1);
  const eps = catalog.seasons[0].episodes;
  assert.equal(eps.length, 2);

  const ep1 = eps.find((e) => e.episode === 1);
  assert.equal(ep1.id, 'al-e0001');
  assert.equal(ep1.title, 'Hier kommt Ruffy, der künftige König der Piraten!');
  assert.equal(ep1.url, EPISODE_URL);
  assert.deepEqual(ep1.languages, ['de', 'en']);
  assert.deepEqual(ep1.resolutions, ['720p', '1080p']);
  assert.equal(ep1.hosters.length, 2);

  const g1 = ep1.hosters.find((h) => h.id === 'group-1');
  assert.equal(g1.name, 'Tanuki/DRiFTKiNG: 720p');
  assert.equal(g1.language, 'de');
  assert.equal(g1.resolution, '720p');
  assert.equal(g1.streamType, 'page');
  assert.equal(g1.meta.enc, 'WyJtZWRpYSIsIm9uZS1waWVjZSIsImRvd25sb2FkcyIsMSwwXQ==');
  assert.deepEqual(g1.meta.hosterIds, ['ddownload', 'rapidgator']);
  assert.deepEqual(g1.meta.subs, { label: 'Deutsch', code: 'de' });

  const g2 = ep1.hosters.find((h) => h.id === 'group-2');
  assert.equal(g2.name, 'ZeroToHero: 1080p');
  assert.equal(g2.language, 'en');
  assert.equal(g2.resolution, '1080p');

  const ep2 = eps.find((e) => e.episode === 2);
  assert.equal(ep2.hosters.length, 1);
  assert.equal(ep2.hosters[0].id, 'group-1');
});

test('discoverAnimeLoadsCatalog returns an empty season list for pages without groups', () => {
  const catalog = discoverAnimeLoadsCatalog('<html><body>nothing</body></html>', { url: EPISODE_URL });
  assert.equal(catalog.kind, 'series');
  assert.deepEqual(catalog.seasons, []);
});

test('resolveAnimeLoadsEpisode solves the captcha oracle and follows the leave chain', async () => {
  const calls = [];
  const ctx = alMockCtx(EPISODE_URL, [
    ['files/captcha', (u, body) => {
      if (body.includes('rT=1')) {
        return { ok: true, status: 200, url: u, text: JSON.stringify(['h1', 'h2', 'h3', 'h4', 'h5']), contentType: 'application/json' };
      }
      return { ok: true, status: 200, url: u, text: body.includes('pC=h3') ? '1' : '', contentType: 'text/plain' };
    }],
    ['ajax/captcha', (u, body) => ({
      ok: true,
      status: 200,
      url: u,
      text: JSON.stringify({
        code: 'success',
        message: 'Success',
        info: 'downloads',
        content: { '1': { hoster: 'voesx', hoster_name: 'VoeSX', count: 1, links: [{ link: 'TOKEN123' }] } },
      }),
      contentType: 'application/json',
    })],
    ['/leave/', { ok: true, status: 200, url: 'https://cdn.voetest.example/x/master.m3u8', text: '', contentType: 'application/x-mpegURL' }],
  ], calls);

  const episode = {
    url: EPISODE_URL,
    hosters: [{ id: 'group-1', meta: { enc: ROW_ENC, hosterIds: ['voesx', 'rapidgator'] } }],
  };
  const res = await resolveAnimeLoadsEpisode(episode, { filename: 'One Piece 0001' }, ctx);

  assert.equal(res.streamUrl, 'https://cdn.voetest.example/x/master.m3u8');
  assert.equal(res.streamType, 'hls');
  assert.equal(res.headers.Referer, EPISODE_URL);
  assert.equal(res.filename, 'One Piece 0001');

  const rT1 = calls.filter((c) => c.url.includes('files/captcha') && c.body.includes('rT=1'));
  const rT2 = calls.filter((c) => c.url.includes('files/captcha') && c.body.includes('rT=2'));
  assert.equal(rT1.length, 1);
  assert.equal(rT2.length, 3); // h1 and h2 miss, h3 wins
  assert.ok(rT2[2].body.includes('pC=h3'));

  const ajax = calls.find((c) => c.url.includes('ajax/captcha'));
  assert.ok(ajax, 'ajax/captcha called');
  assert.ok(ajax.body.includes('response=captcha'));
  assert.ok(ajax.body.includes('captcha-hf=h3'));
  assert.ok(ajax.body.includes(`enc=${encodeURIComponent(ROW_ENC)}`));

  const leave = calls.find((c) => c.url.includes('/leave/'));
  assert.ok(leave, 'leave chain followed');
  assert.ok(leave.url.startsWith('https://www.anime-loads.org/leave/TOKEN123'));
});

test('resolveAnimeLoadsEpisode solves the DDoS-Guard challenge before retrying', async () => {
  let firstHit = true;
  const calls = [];
  const ctx = alMockCtx(EPISODE_URL, [
    ['files/captcha', (u, body) => {
      if (body.includes('rT=1') && firstHit) {
        firstHit = false;
        return {
          ok: false,
          status: 403,
          url: u,
          text: '<!doctype html><html><head><title>DDoS-Guard</title></head><body>challenge</body></html>',
          contentType: 'text/html',
        };
      }
      if (body.includes('rT=1')) {
        return { ok: true, status: 200, url: u, text: JSON.stringify(['h1', 'h2']), contentType: 'application/json' };
      }
      return { ok: true, status: 200, url: u, text: body.includes('pC=h2') ? '1' : '', contentType: 'text/plain' };
    }],
    ['check.ddos-guard.net/check.js', {
      ok: true, status: 200, url: 'https://check.ddos-guard.net/check.js',
      text: 'var ids = ["/id/TESTRID123"];', contentType: 'application/javascript',
    }],
    ['/.well-known/ddos-guard/id/', { ok: true, status: 200, url: 'https://www.anime-loads.org/.well-known/ddos-guard/id/TESTRID123', text: '', contentType: 'image/gif' }],
    ['check.ddos-guard.net/set/id/', { ok: true, status: 200, url: 'https://check.ddos-guard.net/set/id/TESTRID123', text: '', contentType: 'image/gif' }],
    ['ajax/captcha', {
      ok: true, status: 200, url: 'https://www.anime-loads.org/ajax/captcha',
      text: JSON.stringify({ code: 'success', content: { '1': { hoster: 'rapidgator', links: [{ link: 'TOK' }] } } }),
      contentType: 'application/json',
    }],
    ['/leave/', { ok: true, status: 200, url: 'https://example-cdn.example/x/movie.mp4', text: '', contentType: 'video/mp4' }],
  ], calls);

  const episode = { url: EPISODE_URL, hosters: [{ id: 'group-1', meta: { enc: ROW_ENC, hosterIds: ['rapidgator'] } }] };
  const res = await resolveAnimeLoadsEpisode(episode, {}, ctx);

  assert.equal(res.streamUrl, 'https://example-cdn.example/x/movie.mp4');
  assert.equal(res.streamType, 'progressive');
  assert.ok(calls.some((c) => c.url.includes('check.ddos-guard.net/check.js')));
  assert.ok(calls.some((c) => c.url.includes('/.well-known/ddos-guard/id/TESTRID123')));
  assert.ok(calls.some((c) => c.url.includes('check.ddos-guard.net/set/id/TESTRID123')));
  // the challenged request was retried exactly once more
  assert.equal(calls.filter((c) => c.url.includes('files/captcha') && c.body.includes('rT=1')).length, 2);
});

test('resolveAnimeLoadsEpisode hands an unresolved host page to the passive detector', async () => {
  const ctx = alMockCtx(EPISODE_URL, [
    ['files/captcha', (u, body) => (body.includes('rT=1')
      ? { ok: true, status: 200, url: u, text: JSON.stringify(['h1']), contentType: 'application/json' }
      : { ok: true, status: 200, url: u, text: '1', contentType: 'text/plain' })],
    ['ajax/captcha', {
      ok: true, status: 200, url: 'https://www.anime-loads.org/ajax/captcha',
      text: JSON.stringify({ code: 'success', content: { '1': { hoster: 'rapidgator', links: [{ link: 'TOK' }] } } }),
      contentType: 'application/json',
    }],
    ['/leave/', {
      ok: true, status: 200, url: 'https://rapidgator.net/file/abc123/some-file.html',
      text: '<!doctype html><html><body><h1>Rapidgator</h1></body></html>', contentType: 'text/html',
    }],
  ]);
  const episode = { url: EPISODE_URL, hosters: [{ id: 'group-1', meta: { enc: ROW_ENC, hosterIds: ['rapidgator'] } }] };
  const res = await resolveAnimeLoadsEpisode(episode, {}, ctx);
  assert.equal(res.streamUrl, '');
  assert.equal(res.pageUrl, 'https://rapidgator.net/file/abc123/some-file.html');
});

test('resolveAnimeLoadsEpisode gives up after the captcha rounds are exhausted', async () => {
  const ctx = alMockCtx(EPISODE_URL, [
    ['files/captcha', (u, body) => (body.includes('rT=1')
      ? { ok: true, status: 200, url: u, text: JSON.stringify(['h1', 'h2']), contentType: 'application/json' }
      : { ok: true, status: 200, url: u, text: '', contentType: 'text/plain' })],
  ]);
  const episode = { url: EPISODE_URL, hosters: [{ id: 'group-1', meta: { enc: ROW_ENC, hosterIds: [] } }] };
  await assert.rejects(() => resolveAnimeLoadsEpisode(episode, {}, ctx), /captcha not solved/);
});

test('resolveAnimeLoadsEpisode rejects an episode without a row encoding', async () => {
  const ctx = alMockCtx(EPISODE_URL, []);
  const episode = { url: EPISODE_URL, hosters: [{ id: 'group-1', meta: {} }] };
  await assert.rejects(() => resolveAnimeLoadsEpisode(episode, {}, ctx), /missing row encoding/);
});
