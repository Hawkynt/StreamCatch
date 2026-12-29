import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSerienstreamUrl,
  parseSerienstreamPageUrl,
  parseSeriesName,
  parseSeasonLinks,
  parseEpisodeRow,
  parseEpisodeRows,
  parseEpisodePageLinks,
  selectEpisodeLink,
  rankEpisodeLinks,
  decodeVoePlayerConfig,
  decodeVoeConfigString,
  extractNextStep,
  buildDoodMediaUrl,
  buildEpisodeFilename,
  streamTypeFromUrl,
  discoverSerienstreamCatalog,
  resolveSerienstreamEpisode,
} from '../extension/src/domain/serienstream.js';

// Mock plugin context: routes are [urlFragment, response] pairs; strings are HTML pages,
// objects are { ok?, status?, url?, text, contentType? }. Unrouted URLs return an empty page.
function mockCtx(url, routes, { html = '' } = {}) {
  return {
    url,
    html,
    title: '',
    async fetchText(u, opts) {
      const key = String(u);
      for (const [pat, res] of routes) {
        if (!key.includes(pat)) continue;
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

// Live fixtures captured from serienstream.to / voe.sx / brittanytotalunder.com / playmogo.com.
const SERIES_HEAD = `<title>Arrow Staffel 1 | SerienStream (S.to)</title>
<h1 class="h2 mb-1 fw-bold">
            Arrow
                                </h1>
<nav class="mb-2" id="season-nav">
    <ul class="nav list-items-nav">
        <li class="nav-item me-2">
            <span class="season-pills__label">Staffeln:</span>
        </li>

                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-1"
                    class="alphabet-link nav-link bg-primary "
                    data-season-pill="1"
                > 1 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-2"
                    class="alphabet-link nav-link  "
                    data-season-pill="2"
                > 2 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-3"
                    class="alphabet-link nav-link  "
                    data-season-pill="3"
                > 3 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-4"
                    class="alphabet-link nav-link  "
                    data-season-pill="4"
                > 4 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-5"
                    class="alphabet-link nav-link  "
                    data-season-pill="5"
                > 5 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-6"
                    class="alphabet-link nav-link  "
                    data-season-pill="6"
                > 6 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-7"
                    class="alphabet-link nav-link  "
                    data-season-pill="7"
                > 7 </a>
            </li>
                    
            <li class="nav-item me-1 mb-2">
                <a
                    href="/serie/arrow/staffel-8"
                    class="alphabet-link nav-link  "
                    data-season-pill="8"
                > 8 </a>
            </li>
            </ul>
</nav>`;
const EPISODE_ROWS = `<table><tbody>
<tr
                    class="episode-row  "
                    onclick="window.location='/serie/arrow/staffel-1/episode-1'"
                >
                    <th scope="row" class="text-center fw-semibold episode-number-cell">1</th>
                    
                    
                    <td class="fw-medium episode-title-cell">
                        <strong class="d-block episode-title-ger" title="Die Rückkehr">Die Rückkehr</strong>
                        <span class="text-white-50 episode-title-eng" title="Pilot">
                Pilot
            </span>

                                            </td>

                    
                    <td class="episode-watch-cell">
                                                    <div class="text-end gap-1 d-flex justify-content-end align-items-center">
                                                                                                            <img src="/storage/providers/voe.svg" 
                                             alt="VOE" 
                                             title="VOE" 
                                             class="watch-link" 
                                             width="32" 
                                             height="32"
                                             style="object-fit: contain; display: block;">
                                                                                                </div>
                                            </td>
                    
                    <td class="text-end episode-language-cell">
                                                                                    <svg class="watch-language large svg-flag-german" width="44" height="32" viewBox="0 0 465 336" fill="currentColor">
                                    <use href="#icon-flag-german"></use>
                                </svg>
                                                            <svg class="watch-language large svg-flag-english" width="44" height="32" viewBox="0 0 465 336" fill="currentColor">
                                    <use href="#icon-flag-english"></use>
                                </svg>
                                                                        </td>
                </tr>
<tr
                    class="episode-row  "
                    onclick="window.location='/serie/arrow/staffel-1/episode-2'"
                >
                    <th scope="row" class="text-center fw-semibold episode-number-cell">2</th>
                    
                    
                    <td class="fw-medium episode-title-cell">
                        <strong class="d-block episode-title-ger" title="Das Vermächtnis">Das Vermächtnis</strong>
                        <span class="text-white-50 episode-title-eng" title="Honor Thy Father">
                Honor Thy Father
            </span>

                                            </td>

                    
                    <td class="episode-watch-cell">
                                                    <div class="text-end gap-1 d-flex justify-content-end align-items-center">
                                                                                                            <img src="/storage/providers/voe.svg" 
                                             alt="VOE" 
                                             title="VOE" 
                                             class="watch-link" 
                                             width="32" 
                                             height="32"
                                             style="object-fit: contain; display: block;">
                                                                                                </div>
                                            </td>
                    
                    <td class="text-end episode-language-cell">
                                                                                    <svg class="watch-language large svg-flag-german" width="44" height="32" viewBox="0 0 465 336" fill="currentColor">
                                    <use href="#icon-flag-german"></use>
                                </svg>
                                                            <svg class="watch-language large svg-flag-english" width="44" height="32" viewBox="0 0 465 336" fill="currentColor">
                                    <use href="#icon-flag-english"></use>
                                </svg>
                                                                        </td>
                </tr>
</tbody></table>`;
const EPISODE_PAGE_VOE = `<meta name="csrf-token" content="cJtzNjXr9LJizBfPwdeL49jkbR0mWaTkJ80ypYIi">
<div id="episode-links">
<button type="button"
                                                                    class="link-box btn btn-dark w-100 text-start gap-2"
                                                                    data-link-id="24414779"
                                                                    data-play-url="/r?t=eyJpdiI6IkJDblY3UUdDMkdHaVNnbm9IVXUxYmc9PSIsInZhbHVlIjoiQmFJTXVpTFlCNmdONjJVVkZMZHNRaXI0Z2lsd3YxUlVySWxKRkw0NEJUWWxrK1JuYTNwKzNLN0pFY3A4RnlBM3ZVQmJWQVN0QWJTOTBZN1dUOHhGYWc9PSIsIm1hYyI6IjI4MGM3N2FiMDYxYzUwYjlkNzA2OTZlNGNjZTY4MzZhMzExNDFkZTFhNjkzNWVkMmE5NDFiYzg4OWJjY2E2ZWMiLCJ0YWciOiIifQ%3D%3D"
                                                                    data-auto-embed="1"
                                                                    data-provider-name="VOE"
                                                                    data-language-label="Deutsch"
                                                                    data-language-id="1"
                                                            >
<button type="button"
                                                                    class="link-box btn btn-dark w-100 text-start gap-2"
                                                                    data-link-id="25107141"
                                                                    data-play-url="/r?t=eyJpdiI6IiswK2NmQmF2K0F3TFo2TDFsL0s2WEE9PSIsInZhbHVlIjoialhwdGoybllIaDV0L0JPdjFhUlRQSmJUeDJvWkgxSU9BOEE4VFlRRWhXL255L1dNRGl2Z2lsUUhZUFpXd0pUQ0tneDMvRjlDa3liTGZNSDd6LzZpVXc9PSIsIm1hYyI6IjRmZjFiNDgyOWViZWM5NDgwMjI4NGQyMTNkN2I4MzczZmQ5MTdlMTcxMGIxNGRjMzBiMDUzZTAyNjE1MTE5MzAiLCJ0YWciOiIifQ%3D%3D"
                                                                    data-auto-embed="1"
                                                                    data-provider-name="VOE"
                                                                    data-language-label="Englisch"
                                                                    data-language-id="2"
                                                            >
</div>`;
const EPISODE_PAGE_DOOD = `<meta name="csrf-token" content="NX1fzc5KDjLzBAWH6R9nzGSzcOl7cdPfjF7KCwBS">
<button type="button"
                                                                    class="link-box btn btn-dark w-100 text-start gap-2"
                                                                    data-link-id="25140189"
                                                                    data-play-url="/r?t=eyJpdiI6InErakQ3L2FsQkdvVG1jSjlEdjAzOGc9PSIsInZhbHVlIjoibFZwelYxWkNQaEMvK0Y2M0lvck8vRlZXT3RIQ1hscTJicm1yUDdqaStlT2FJZkt1elRjK0UxU1RNVENXZFFBNndKWmY1NCtvQXdCa0krRXNENlJBaHc9PSIsIm1hYyI6ImM2MjQ0MTIzNDFkOGZjYWZmMDJlNzFmMWVmY2E0ODBmNmNlMzg2OWUxNDE2MDAyMGMxNzlkMjUzZTVlZDVlMDEiLCJ0YWciOiIifQ%3D%3D"
                                                                    data-auto-embed="1"
                                                                    data-provider-name="VOE"
                                                                    data-language-label="Deutsch"
                                                                    data-language-id="1"
                                                            >
<button type="button"
                                                                    class="link-box btn btn-dark w-100 text-start gap-2"
                                                                    data-link-id="23591004"
                                                                    data-play-url="/r?t=eyJpdiI6InJmWmRBZmtkR2I3dmVuQ2NSY1VhaXc9PSIsInZhbHVlIjoicDJIZ0ZSVTR2RTd0UzA1bWE2T3NBTFZGV1hQVlc4U09CamhvL0F0dWl5UEdTVnVES3J6Q2dTdnJleVlrK2x5bUwrUkE1ZW5TdzZ5NU9ydUsrYTNyc0E9PSIsIm1hYyI6ImQxZmViMzM4N2I2OTkxMjRmMTNjNDU4Y2IwY2ZhMmRiZDMyZWQ1NDVkNjI2NWZhNzJkMThmNTZjMTM4N2Q4MGIiLCJ0YWciOiIifQ%3D%3D"
                                                                    data-auto-embed="1"
                                                                    data-provider-name="Doodstream"
                                                                    data-language-label="Deutsch"
                                                                    data-language-id="1"
                                                            >
<button type="button"
                                                                    class="link-box btn btn-dark w-100 text-start gap-2"
                                                                    data-link-id="25155993"
                                                                    data-play-url="/r?t=eyJpdiI6Ims2cXVQSmFjWTVqdlFIRDZ2bUcwTHc9PSIsInZhbHVlIjoiRTg0Sk5ucEV4bExYNGJjajc5L1lkZUxGNm9yaWRVbDBpZk5rVVdteFhpUkwvVG9SZStDNkd3RUtTY1RhSExSNEJ0RFdlU1RMbVVsUFFScWdOWkx5N3c9PSIsIm1hYyI6IjM2Zjc3NDIxN2U3NzIzNzE0ZGIyNTgyOTE4NzYxMjNmYmYyOTYxMGRjZGFlN2YzODE3ZGFlNmRiZjkwYzgxZTAiLCJ0YWciOiIifQ%3D%3D"
                                                                    data-auto-embed="1"
                                                                    data-provider-name="VOE"
                                                                    data-language-label="Englisch"
                                                                    data-language-id="2"
                                                            >`;
const VOE_REDIRECT_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Redirecting...</title>
</head>
<body>
<script>
        if (typeof localStorage !== 'undefined') {
            const permanentToken = localStorage.getItem('permanentToken');
            if (permanentToken) {
                const currentUrl = new URL(window.location.href);
                currentUrl.searchParams.set('permanentToken', permanentToken);
                window.location.href = currentUrl.toString();
            } else {
                window.location.href = 'https://brittanytotalunder.com/e/rjm5p3ugg9pq';
            }
        } else {
            window.location.href = 'https://brittanytotalunder.com/e/rjm5p3ugg9pq';
        }
    </script>
</body>
</html>`;
const BTU_CONFIG_SCRIPT = `<script type="text/javascript">["CR1J~@MKyE#&pR98~@JHcq~@rSyY*~MJgI~@AzHm~@o3Sy@$n1IY~@M3AA@$pIkf#&pz1Z!!omEn#&KUt8^^JI0m#&omIz~@oUcf*~GUb3@$EyO4%?FT1Z^^BHkf!!MKyi~@AJM8!!JKOa%?nKqX!!KK1A~@Ex9f!!FSqG*~oy1T#&HKb0*~pR9F!!CSux*~JQuL~@IIt4!!JTE3#&IT1E^^sTck%?GmuW#&pSt0@$r3OH!!rREY%?HUkz*~oH94!!FIcy@$sSx1#&IKuV#&E1OW^^FHqD~@Imu8*~M3yA*~pJMS%?AT1y%?pT5U!!HUkD*~I1A4*~HIgp^^pREU!!Ha0m%?E2M9#&KIMD!!ZmqJ!!HacV@$I1Am!!KIMG!!ryEn~@IUqE!!FSqY@$o25L^^r1Nm@$IT9A@$JzME*~n0yn!!BQDm!!KJj8!!Z11i!!GGMx*~Jy1k~@MQqp^^F2I6~@HRgz#&JI1W@$HScM~@E1ci#&ASqq~@owkj^^MKOD~@oIR3~@oa1D*~BRkK*~Hwkp~@pR16^^ERqE^^Z0uK~@H29q!!oSS6%?nxqF^^Z1uU^^Hwuz*~I1N8!!HUSA~@oIxm^^HGx0^^pSIl*~pmAa%?A1IX!!KJ1q*~FTuh*~rmIK*~E1SM!!JQqL*~FyIk%?q1ux*~n1yh~@HJkA~@pTMT^^p1cM%?AIkK^^nQEi~@o1Eo#&ARqa^^ZyEU%?Map4@$oTIc^^KJ1b^^sSOY^^MGEp!!J1R2#&pycb^^pQkT%?JmuH!!E1R3*~EU1C@$MxyU!!HUy6%?FI1e~@CRcy*~rTp2~@MJ48*~Eygi~@BScx*~pGun~@KKy6*~JJI5^^HKOC!!qGun~@MUMS~@J2q3~@GSgq*~Z29j*~MwMi@$Ayk4#&JHca^^n3gj#&G3IA^^Ay00!!EQMa@$pKAX~@nUqE*~oJE7^^KIcy!!r01U*~KGIz^^J094!!IGIp#&q0un*~MT5M^^JzI3~@IUSy~@o1Ik~@MKyE@$pTMi#&HIga@$rKb0#&G2Mm^^sJM6@$IHga%?px1f!!Hzk6*~pTL0%?CQEz~@sIx1@$KT1W^^AIfm@$HIcq%?sT9X@$KJk6#&Iy19~@r1cp^^pUAg%?GT5M!!AJq5%?r0cy*~nmj0~@Ma1M~@AIkg#&FGIo~@Z1Sn~@KKki@$Fy1f@$rzkZ~@HHyK@$HJE7*~Z115@$rmIq!!o2qW#&IxIE@$E2u6#&IRcI~@H3qL%?IyEq@$JSOF~@HGAz^^sJ9K@$MSkW%?AIt2^^FGIL!!oKAn~@JSyA!!oSWf@$IQMz^^o1yo*~Mz9A%?pHk2#&ZmEn~@BHk8~@Mz9a*~Jyj0*~M3Oy~@n3f1@$J3yi%?Fy00^^FKOZ*~qxkf@$GQyZ*~Iy1k!!FIca~@pGun@$KUL8@$ATIm@$IIca!!nmkW!!M3MM@$J1kj#&JHcq*~oUcJ^^KK17#&Jykj!!p21Z*~rJ9X#&KGEW@$AIgm!!IHgy~@AQEj~@GUMZ!!Iy1h~@GJkF!!oSt1~@KJgM#&Ay14@$FHcy@$nISk*~MKyi~@Fzq6!!FGIp#&nIIY#&MGEW@$pS1i%?IKOZ!!qwZ0*~JwyZ@$sTM4%?CScx@$Z0Io*~KT1A!!Ex9a!!AUSZ~@rxk9!!HJkl@$oHk2%?JKOp@$n3gj~@GUMZ*~EyS6*~AUOZ*~BHkJ%?KKci@$F2qf%?rzkZ#&BREg!!HU0m!!oJI9!!FKOA@$rxEK#&HKjm^^E2M9~@KIMD@$ZmqJ*~HacV~@I1Am*~KIMG^^ryEn%?IUqE@$FSqY~@o25L^^r1Nm*~IT9A*~JzME%?n0yn*~BQDm#&KJj8^^Z11i^^GGMx@$Jy1k~@MQqp*~F2I6!!HRgz*~JI1W!!HScM@$E1ci~@ASqq!!owkj!!MKOD@$oIR3!!oa1D~@BRkK!!Hwkp~@pR16!!ERqE~@Z0uK!!H29q#&oSS6!!nxqF#&Z1uU!!Hwuz^^I1N8#&HUSA@$FII9!!HR1A#&JS1J@$FGMJ%?II1X^^IaM7#&JyEi#&EIgJ%?p3qj%?IGIa%?JSW3@$ryuH*~q1kj%?IS1I#&F2u8^^o1yE@$Ezqi%?Mz1e%?AIuL~@ARqa*~ZyEU~@Map4!!oTIc%?KJ1b@$sSOY%?MGEp#&J1R2~@pycb~@pQkT#&JmuH^^E1R3#&EU1C^^MxyU#&HUy6~@FIS6#&AQIC~@Myyj^^MKAa#&pTIi~@CRMo^^qmj1%?KUu2#&pTIm#&r0cz#&AQEf^^Mz9I!!J2E8@$M1gb~@oGun@$KGAW~@FzI4~@qaOz@$pIyU#&MwMa%?pTD3#&AQID#&qRyk^^KKqW^^pIOh^^KK1a!!qmqX^^KJ00@$Iykm@$IIcq^^qmET!!M3uM@$Fzq4!!CQIp^^sSx1%?MwD8*~Eyg5*~rz9F*~sHIY~@MmAe~@pRj5*~GSMq*~qz9j%?KJk2~@Ayb5^^GUkx!!oHyj*~KUM7!!Jykj#&GHMC*~oQAL*~HQEl@$FIqk%?CRcy^^pIx1^^JHkW*~Z1N3#&EHqq*~FQjm%?Ix1S~@o1I7^^AmAH!!sISo@$HaAe~@JIkK*~M1gp!!I1Sj*~MSIM%?JIA7!!GKSA*~rQEK!!MaOh!!E1O8#&HSqG@$rSSo!!KUOR!!E1N0#&GSqG*~rySk~@GKgH^^oH84*~ESqD~@CT5j!!GGkR#&E11S#&AQIH^^HTqL*~IyMW#&sIEU!!JKOp!!rmEV*~Jyki~@J1qk@$GGIK~@pIyj*~MaIq^^o2q0#&n21a!!qxI9@$MacM!!o1y6^^KSyE*~KSyn^^H29I*~AJI4!!KKkD^^AJcK#&Ha1h#&oIN4%?Z21q!!pREU#&HQAH~@I1N8*~JUOA^^AHEU@$HwqH*~I1R3%?oa1E^^rmA9!!MaOR*~I1M9%?ERyx*~E0xm@$Ia04@$Fzq9#&n0yK!!Jx1V#&M11a%?FIc5!!KGMa%?r2MX#&JUce!!FJI8%?r3Oz^^ryIW#&HS1W!!pIR5!!CRcI@$J01n*~HmZ8*~E1V0~@HIqy*~rRko@$KGAE~@J1k3^^CRMo#&Z1x1#&MaMA%?J2q4#&rzky#&qwgi#&HGyA!!sJM2!!JJ1a*~ATMg~@MQuq~@AH9z^^o0qE%?Z2cU^^HUy6^^JIO6^^B0Mo%?sSOY%?MKV8^^Eygi%?BScx~@pGun%?KKy6@$JJI5*~HKOC@$qGun@$MUMS^^J2q3#&GSgq#&Z29j*~MwMi%?Ayk4~@JHca!!n3gj^^G3IA@$Ay00^^EQMa%?pKAX^^nUqE%?oJE7*~KIcy@$r01U^^KGIz^^J094^^IGIp%?q0un^^MT5M^^JzI3@$IUSy^^o1Ik~@MKyE!!pTMi#&HIga@$rKb0^^G2Mm!!sJM6~@IHga%?px1f%?HzkL!!AIk8~@JGMy!!sH1T%?G2kH#&E2M3#&BTkK*~H29X%?JIWM~@FSyF%?o1cC~@Z1kg^^HQp4^^Izue~@GIya*~qx1h~@G3cS%?oIN2@$A2ky%?nmEj#&Mz9a~@ox97#&ESqI*~r0E9#&JUuz^^AzI8@$GIgH~@oUWg%?GT97%?Fzqm@$IKSZ^^qyt1@$MaMW^^pS05@$GTkz~@o1In!!MUME#&J113~@o0ca#&nIyX#&MJkW^^AJMm@$IKOZ%?qxEU!!HUcR%?E1O6^^ESqE*~BHkJ@$KGyi!!AJMc#&GIgq@$pS1n%?M2kA#&Ex96^^nyqD%?BHkT*~MQAa%?pTIi%?rmIo@$sSyj%?KKOM~@pIkf@$rzkZ!!omt1~@MKuA*~oSWf@$IScp@$rKgn*~KKkS#&Ayge^^IIgp~@oxyX%?M280#&pRk2*~GSMz~@rz99*~KKSM!!AyO6%?JIqy~@qR1k%?GQyZ~@Iy1h@$CQIp#&nIyX!!MKAq%?pRk2!!JQIz*~qxyj#&KGyZ%?sTEg%?JHcx#&oH1T!!G29M^^pJLm#&p21Z%?BRyX@$MKcA!!J2Ee~@GHMC%?o1SY%?MJgq*~pSWf!!JRcy#&Z29X!!M2ya@$AzIl#&HKSZ~@qxk8!!KKcm#&pR80*~rwAo*~ox1o*~KUyA#&Jzu8^^CRca^^sGkM~@Maci~@sI1k!!JGMD*~ryyK^^MKEA^^Ax9z~@JHcx~@oHx1~@KUy6^^JJI5~@HKOC~@sSyX@$KKuM!!F2Ie@$IGMy@$Z29k#&MJgI#&F2qm%?GKSp*~rKb0!!G2Mm%?sJM6@$IHga^^px1f~@Hzk6~@JzEe%?BUOp@$q1yY@$MQAA%?Ex9f#&IRgx~@pJ9j^^Mapm%?AJHm^^IGMy%?oR1f@$Hzj3!!AJIm@$IIgx!!sGkX@$Mzx8^^AI15@$r3OZ%?qxkf@$GQyZ*~EzI8#&JGMo%?rJp1%?MKMA#&Ex9f#&GTkF~@oTcX^^M2gS^^Ayg5!!MmIy%?qx1T!!G29E~@F2Ie^^KKOF~@oSEn!!KKMA^^Jyk4#&JGIo~@rJp1~@MKMA#&Ex9i@$JKSz~@Z3Ag^^GUR4#&JzE8~@FHcx%?sH1T@$G2kZ~@pSL5^^HGEC*~Mapm!!GwEE~@FSL1%?ISgH^^AIk9%?HGMD%?oIuD@$p29K%?paZm!!HKkV^^FIW0^^FKSz~@BT5W@$JQMD%?JIH1@$naSK^^EKZ2*~IKOi#&AyM5^^JJ1b!!qx1i*~IHyA!!J1qh^^qmAq^^rKcW^^Iz5e@$oyy5!!GJkF!!oT5o!!KKIA~@sTt=^^"]</script>`;
const R_META_REFRESH_PAGE = `<!DOCTYPE html>
<html>
    <head>
        <meta charset="UTF-8" />
        <meta http-equiv="refresh" content="0;url='https://voe.sx/e/rjm5p3ugg9pq'" />

        <title>Redirecting to https://voe.sx/e/rjm5p3ugg9pq</title>
    </head>
    <body>
        Redirecting to <a href="https://voe.sx/e/rjm5p3ugg9pq">https://voe.sx/e/rjm5p3ugg9pq</a>.
    </body>
</html>`;
const PLAYMOGO_PASS_MD5 = `$.get('/pass_md5/272536168-109-41-1798548681-f3b976145bd2369b062302ca66da5295/hxj191d0zdj5nzheen981emg', function(data) {`;

test('isSerienstreamUrl and parseSerienstreamPageUrl recognise series, season and episode pages', () => {
  assert.equal(isSerienstreamUrl('https://serienstream.to/serie/arrow'), true);
  assert.equal(isSerienstreamUrl('https://www.serienstream.to/serie/arrow/staffel-1'), true);
  assert.equal(isSerienstreamUrl('https://voe.sx/e/abc'), false);
  assert.equal(isSerienstreamUrl('not a url'), false);

  assert.deepEqual(parseSerienstreamPageUrl('https://serienstream.to/serie/arrow'), {
    slug: 'arrow', season: null, episode: null, kind: 'series',
    baseUrl: 'https://serienstream.to/serie/arrow',
  });
  const season = parseSerienstreamPageUrl('https://serienstream.to/serie/dexter-wiedererwachen/staffel-2');
  assert.equal(season.slug, 'dexter-wiedererwachen');
  assert.equal(season.season, 2);
  assert.equal(season.kind, 'season');
  const episode = parseSerienstreamPageUrl('https://serienstream.to/serie/arrow/staffel-1/episode-3');
  assert.equal(episode.season, 1);
  assert.equal(episode.episode, 3);
  assert.equal(episode.kind, 'episode');
  assert.equal(parseSerienstreamPageUrl('https://example.com/serie/arrow'), null);
});

test('parseSeriesName prefers the page h1 and falls back to title and slug', () => {
  assert.equal(parseSeriesName(SERIES_HEAD, 'arrow'), 'Arrow');
  assert.equal(parseSeriesName('<title>Arrow Staffel 1 | SerienStream (S.to)</title>', 'arrow'), 'Arrow');
  assert.equal(parseSeriesName('<html><body></body></html>', 'dexter-wiedererwachen'), 'Dexter Wiedererwachen');
});

test('parseSeasonLinks extracts every staffel link of the series', () => {
  const links = parseSeasonLinks(SERIES_HEAD, 'arrow');
  assert.equal(links.length, 8);
  assert.deepEqual(links.map((l) => l.season), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(links[0].url, 'https://serienstream.to/serie/arrow/staffel-1');
  assert.equal(links[7].url, 'https://serienstream.to/serie/arrow/staffel-8');
  assert.deepEqual(parseSeasonLinks(SERIES_HEAD, 'other-series'), []);
});

test('parseEpisodeRows reads number, titles, provider, languages and URL from tr.episode-row', () => {
  const episodes = parseEpisodeRows(EPISODE_ROWS, { slug: 'arrow', fallbackSeason: 1 });
  assert.equal(episodes.length, 2);
  const first = episodes[0];
  assert.equal(first.season, 1);
  assert.equal(first.episodeNum, 1);
  assert.equal(first.titleDe, 'Die Rückkehr');
  assert.equal(first.titleEn, 'Pilot');
  assert.equal(first.host, 'VOE');
  assert.deepEqual(first.languages, ['Deutsch', 'Englisch']);
  assert.equal(first.url, 'https://serienstream.to/serie/arrow/staffel-1/episode-1');
  assert.equal(first.episodeId, 'staffel-1/episode-1');
  assert.equal(episodes[1].episodeNum, 2);
  assert.equal(episodes[1].titleEn, 'Honor Thy Father');
});

test('parseEpisodeRow deduplicates, derives season from the row URL and builds fallback URLs', () => {
  const row = `<tr class="episode-row" onclick="window.location='/serie/x/staffel-3/episode-7'">
    <th class="episode-number-cell">7</th>
    <td><strong class="episode-title-ger">Folge Sieben</strong></td>
    <td><img src="/storage/providers/doodstream.svg" alt="Doodstream" class="watch-link"></td>
    <td><svg class="svg-flag-english"></svg></td>
  </tr>`;
  const ep = parseEpisodeRow(row, { slug: 'x', fallbackSeason: 1 });
  assert.equal(ep.season, 3);
  assert.equal(ep.episodeNum, 7);
  assert.equal(ep.titleDe, 'Folge Sieben');
  assert.equal(ep.titleEn, 'S03E07');
  assert.equal(ep.host, 'Doodstream');
  assert.deepEqual(ep.languages, ['Englisch']);

  const noOnclick = `<tr class="episode-row"><th class="episode-number-cell">4</th></tr>`;
  const built = parseEpisodeRow(noOnclick, { slug: 'x', fallbackSeason: 2 });
  assert.equal(built.url, 'https://serienstream.to/serie/x/staffel-2/episode-4');

  const dupes = parseEpisodeRows(EPISODE_ROWS + EPISODE_ROWS, { slug: 'arrow' });
  assert.equal(dupes.length, 2);
});

test('parseEpisodePageLinks reads the csrf token and every host link button', () => {
  const voe = parseEpisodePageLinks(EPISODE_PAGE_VOE, 'https://serienstream.to/serie/arrow/staffel-1/episode-1');
  assert.equal(voe.csrfToken, 'cJtzNjXr9LJizBfPwdeL49jkbR0mWaTkJ80ypYIi');
  assert.equal(voe.links.length, 2);
  assert.equal(voe.links[0].provider, 'VOE');
  assert.equal(voe.links[0].language, 'Deutsch');
  assert.equal(voe.links[0].playUrl.startsWith('https://serienstream.to/r?t='), true);
  assert.equal(voe.links[1].language, 'Englisch');

  const dood = parseEpisodePageLinks(EPISODE_PAGE_DOOD, 'https://serienstream.to/serie/dexter-wiedererwachen/staffel-1/episode-1');
  assert.equal(dood.links.length, 3);
  assert.deepEqual(dood.links.map((l) => l.provider), ['VOE', 'Doodstream', 'VOE']);
  assert.ok(dood.links.some((l) => l.provider === 'Doodstream' && l.language === 'Deutsch'));
});

test('selectEpisodeLink honours the language choice and falls back to the first link', () => {
  const links = [
    { language: 'Deutsch', provider: 'VOE' },
    { language: 'Doodstream', provider: 'X' },
    { language: 'Englisch', provider: 'VOE' },
  ];
  assert.equal(selectEpisodeLink(links, '').language, 'Deutsch');
  assert.equal(selectEpisodeLink(links, 'auto').language, 'Deutsch');
  assert.equal(selectEpisodeLink(links, 'englisch').language, 'Englisch');
  assert.equal(selectEpisodeLink(links, 'Deutsch').language, 'Deutsch');
  assert.equal(selectEpisodeLink(links, 'italiano').language, 'Deutsch');
  assert.equal(selectEpisodeLink([], 'deutsch'), null);
});

test('rankEpisodeLinks puts the wanted language first and keeps the rest as fallback candidates', () => {
  const links = [
    { language: 'Deutsch', provider: 'VOE' },
    { language: 'Deutsch', provider: 'Doodstream' },
    { language: 'Englisch', provider: 'VOE' },
  ];
  const de = rankEpisodeLinks(links, 'deutsch');
  assert.deepEqual(de.map((l) => l.provider), ['VOE', 'Doodstream', 'VOE']);
  assert.deepEqual(de.map((l) => l.language), ['Deutsch', 'Deutsch', 'Englisch']);
  const en = rankEpisodeLinks(links, 'Englisch');
  assert.deepEqual(en.map((l) => l.language), ['Englisch', 'Deutsch', 'Deutsch']);
  const auto = rankEpisodeLinks(links, 'auto');
  assert.deepEqual(auto.map((l) => l.language), ['Deutsch', 'Deutsch', 'Englisch']);
  assert.deepEqual(rankEpisodeLinks([], 'deutsch'), []);
});

test('decodeVoePlayerConfig decodes the live voe/brittanytotalunder player config', () => {
  const cfg = decodeVoePlayerConfig(BTU_CONFIG_SCRIPT);
  assert.ok(cfg, 'config decoded');
  assert.equal(typeof cfg.source, 'string');
  assert.match(cfg.source, /master\.m3u8/);
  assert.ok(Array.isArray(cfg.fallback) && cfg.fallback.length > 0);
  assert.match(cfg.fallback[0].file, /\.mp4/);
  assert.match(String(cfg.direct_access_url || ''), /\.mp4/);
  assert.equal(decodeVoePlayerConfig('<html><body>no config</body></html>'), null);
  assert.equal(decodeVoeConfigString('!!!not-base64!!!'), null);
});

test('extractNextStep follows voe JS redirects, meta refreshes and pass_md5 bridges', () => {
  const voeStep = extractNextStep(VOE_REDIRECT_PAGE, 'https://voe.sx/e/rjm5p3ugg9pq');
  assert.equal(voeStep.kind, 'next');
  assert.equal(voeStep.url, 'https://brittanytotalunder.com/e/rjm5p3ugg9pq');

  const metaStep = extractNextStep(R_META_REFRESH_PAGE, 'https://serienstream.to/r?t=abc');
  assert.equal(metaStep.kind, 'next');
  assert.equal(metaStep.url, 'https://voe.sx/e/rjm5p3ugg9pq');

  const passStep = extractNextStep(PLAYMOGO_PASS_MD5, 'https://playmogo.com/e/zvpic8g3u2pn');
  assert.equal(passStep.kind, 'pass_md5');
  assert.equal(passStep.url, 'https://playmogo.com/pass_md5/272536168-109-41-1798548681-f3b976145bd2369b062302ca66da5295/hxj191d0zdj5nzheen981emg');
  assert.equal(passStep.token, 'hxj191d0zdj5nzheen981emg');

  const cfgStep = extractNextStep(BTU_CONFIG_SCRIPT, 'https://brittanytotalunder.com/e/rjm5p3ugg9pq');
  assert.equal(cfgStep.kind, 'final');
  assert.match(cfgStep.url, /\.mp4/);

  const srcStep = extractNextStep("<script>var source = 'https://cdn.example/x/movie.mp4?tok=1';</script>", 'https://host.example/e/abc');
  assert.equal(srcStep.kind, 'final');
  assert.equal(srcStep.url, 'https://cdn.example/x/movie.mp4?tok=1');

  assert.equal(extractNextStep('<html><body>nothing here</body></html>', 'https://host.example/e/abc'), null);
  assert.equal(extractNextStep('', 'https://host.example/e/abc'), null);
});

test('buildDoodMediaUrl appends the random suffix and token/expiry query like the host player', () => {
  const base = 'https://ty665er.cloudatacdn.com/u5kj2fp4/pk451c2yvh~';
  const url = buildDoodMediaUrl(base, 'hxj191d0zdj5nzheen981emg', 1798548710000, 'Nyh3egyXYG');
  assert.equal(url, base + 'Nyh3egyXYG?token=hxj191d0zdj5nzheen981emg&expiry=1798548710000');
  const randomised = buildDoodMediaUrl(base, 'tok', 1);
  assert.match(randomised, /~[A-Za-z0-9]{10}\?token=tok&expiry=1$/);
  assert.equal(buildDoodMediaUrl('', 'tok', 1), '');
});

test('buildEpisodeFilename produces <Series> SxxExx <Title> names', () => {
  assert.equal(
    buildEpisodeFilename({ seriesName: 'Arrow', season: 1, episodeNum: 1, titleDe: 'Die Rückkehr', titleEn: 'Pilot' }),
    'Arrow S01E01 Die Rückkehr',
  );
  assert.equal(
    buildEpisodeFilename({ seriesName: 'Arrow', season: 2, episodeNum: 7, titleDe: 'X', titleEn: 'The Job', useEnglishTitle: true }),
    'Arrow S02E07 The Job',
  );
  assert.equal(
    buildEpisodeFilename({ seriesName: 'A/B: C', season: 10, episodeNum: 12, titleDe: 'Foo?Bar|Baz' }),
    'A-B- C S10E12 Foo-Bar-Baz',
  );
  assert.equal(
    buildEpisodeFilename({ seriesName: 'X', season: 1, episodeNum: 3, titleDe: '', titleEn: '' }),
    'X S01E03 Folge 3',
  );
});

test('streamTypeFromUrl classifies resolved media URLs', () => {
  assert.equal(streamTypeFromUrl('https://cdn.example/master.m3u8?t=abc'), 'hls');
  assert.equal(streamTypeFromUrl('https://cdn.example/x/urlset/master.m3u8'), 'hls');
  assert.equal(streamTypeFromUrl('https://cdn.example/x.mpd'), 'dash');
  assert.equal(streamTypeFromUrl('https://cdn.example/movie.mp4?token=1'), 'progressive');
  assert.equal(streamTypeFromUrl('https://cdn.example/sbzlh8pv9t~Nyh3egyXYG?token=1&expiry=2'), 'progressive');
});

// ---- Plugin driver tests (mock ctx, no network) ----

test('discoverSerienstreamCatalog builds a series catalog from a season page', async () => {
  const ctx = mockCtx('https://serienstream.to/serie/arrow', [], { html: SERIES_HEAD + EPISODE_ROWS });
  const catalog = await discoverSerienstreamCatalog(ctx.html, ctx);
  assert.equal(catalog.kind, 'series');
  assert.equal(catalog.title, 'Arrow');
  assert.equal(catalog.seasons.length, 1);
  assert.equal(catalog.seasons[0].season, 1);
  assert.equal(catalog.seasons[0].title, 'Staffel 1');
  const eps = catalog.seasons[0].episodes;
  assert.equal(eps.length, 2);
  assert.equal(eps[0].id, 'staffel-1/episode-1');
  assert.equal(eps[0].episode, 1);
  assert.equal(eps[0].title, 'Die Rückkehr');
  assert.equal(eps[0].url, 'https://serienstream.to/serie/arrow/staffel-1/episode-1');
  assert.deepEqual(eps[0].languages, ['Deutsch', 'Englisch']);
  assert.equal(eps[0].hosters.length, 1);
  assert.equal(eps[0].hosters[0].id, 'serienstream');
  assert.equal(eps[0].hosters[0].streamType, 'page');
  assert.equal(eps[1].episode, 2);
});

test('discoverSerienstreamCatalog fetches the series page when the document has no rows', async () => {
  const ctx = mockCtx('https://serienstream.to/serie/arrow', [
    ['serienstream.to/serie/arrow', SERIES_HEAD + EPISODE_ROWS],
  ], { html: SERIES_HEAD });
  const catalog = await discoverSerienstreamCatalog(ctx.html, ctx);
  assert.equal(catalog.seasons[0].episodes.length, 2);
});

test('resolveSerienstreamEpisode walks the VOE redirect chain to the player config', async () => {
  const episodeUrl = 'https://serienstream.to/serie/arrow/staffel-1/episode-1';
  const ctx = mockCtx(episodeUrl, [
    [episodeUrl, EPISODE_PAGE_VOE],
    ['/r?t=', VOE_REDIRECT_PAGE],
    ['brittanytotalunder.com/e/', BTU_CONFIG_SCRIPT],
  ]);
  const res = await resolveSerienstreamEpisode(
    { url: episodeUrl },
    { language: 'deutsch', filename: 'Arrow S01E01' },
    ctx,
  );
  assert.match(res.streamUrl, /\.mp4/);
  assert.equal(res.streamType, 'progressive');
  assert.equal(res.headers.Referer, 'https://serienstream.to/');
  assert.equal(res.language, 'Deutsch');
  assert.equal(res.filename, 'Arrow S01E01');
});

test('resolveSerienstreamEpisode falls back to the dood pass_md5 bridge when the first host fails', async () => {
  const episodeUrl = 'https://serienstream.to/serie/dexter-wiedererwachen/staffel-1/episode-1';
  const ctx = mockCtx(episodeUrl, [
    [episodeUrl, EPISODE_PAGE_DOOD],
    ['eyJpdiI6InErakQ3', { ok: false, status: 404, text: 'not found', contentType: 'text/html' }],
    ['eyJpdiI6InJmWmRB', PLAYMOGO_PASS_MD5],
    ['pass_md5', { text: 'https://ty665er.cloudatacdn.com/u5kj2fp4/pk451c2yvh~', contentType: 'text/plain' }],
  ]);
  const res = await resolveSerienstreamEpisode({ url: episodeUrl }, { language: 'deutsch' }, ctx);
  assert.match(
    res.streamUrl,
    /^https:\/\/ty665er\.cloudatacdn\.com\/u5kj2fp4\/pk451c2yvh~[A-Za-z0-9]{10}\?token=hxj191d0zdj5nzheen981emg&expiry=\d+$/,
  );
  assert.equal(res.streamType, 'progressive');
  assert.equal(res.language, 'Deutsch');
});

test('resolveSerienstreamEpisode rejects episodes without a url or host links', async () => {
  const ctx = mockCtx('https://serienstream.to/x', []);
  await assert.rejects(() => resolveSerienstreamEpisode({}, {}, ctx), /missing episode url/);
  await assert.rejects(
    () => resolveSerienstreamEpisode({ url: 'https://serienstream.to/serie/arrow/staffel-1/episode-1' }, {}, ctx),
    /no host link/,
  );
});
