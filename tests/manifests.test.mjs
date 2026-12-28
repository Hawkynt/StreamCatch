import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHlsManifest, parseDashManifest, sniffManifestText } from '../extension/src/domain/manifests.js';

const HLS_MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Deutsch",LANGUAGE="de",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="6",URI="audio/de.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English CC",LANGUAGE="en",DEFAULT=YES,URI="subs/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Español",LANGUAGE="es",DEFAULT=NO,URI="subs/es.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5500000,AVERAGE-BANDWIDTH=4900000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002a,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
video/1080p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
video/720p.m3u8
`;

test('parseHlsManifest parses master playlist variants, multiple audio and multiple subtitles', () => {
  const m = parseHlsManifest(HLS_MASTER, 'https://cdn.example/show/master.m3u8');
  assert.equal(m.kind, 'master');
  assert.equal(m.drm, false);
  assert.equal(m.variants.length, 2);
  assert.equal(m.variants[0].width, 1920);
  assert.equal(m.variants[0].height, 1080);
  assert.equal(m.variants[0].frameRate, 60);
  assert.equal(m.variants[0].url, 'https://cdn.example/show/video/1080p.m3u8');
  assert.equal(m.audioTracks.length, 2);
  assert.equal(m.audioTracks[1].language, 'de');
  assert.equal(m.audioTracks[1].url, 'https://cdn.example/show/audio/de.m3u8');
  assert.equal(m.subtitleTracks.length, 2);
  assert.equal(m.subtitleTracks[1].language, 'es');
  assert.equal(m.subtitleTracks[1].url, 'https://cdn.example/show/subs/es.m3u8');
});

test('parseHlsManifest parses RFC 8216 AES-128 clear-key media playlist as non-DRM', () => {
  const media = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-MAP:URI="init.mp4"
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example/k.bin",IV=0x0000000000000000000000000000000a
#EXTINF:5.5,
seg10.ts
#EXTINF:4.5,
seg11.ts
#EXT-X-ENDLIST
`;
  const m = parseHlsManifest(media, 'https://cdn.example/v/1080p.m3u8');
  assert.equal(m.kind, 'media');
  assert.equal(m.drm, false);
  assert.equal(m.encrypted, 'aes-128');
  assert.equal(m.durationSeconds, 10);
  assert.equal(m.initUrl, 'https://cdn.example/v/init.mp4');
  assert.equal(m.segments.length, 2);
  assert.equal(m.segments[0].sequence, 10);
  assert.equal(m.segments[0].key.uri, 'https://keys.example/k.bin');
  assert.equal(m.segments[0].key.iv, '0x0000000000000000000000000000000a');
});

test('parseHlsManifest detects FairPlay / SAMPLE-AES / Widevine DRM and sets drm=true', () => {
  const fairplay = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://asset-1",KEYFORMAT="com.apple.streamingkeydelivery"
#EXTINF:6.0,
seg0.ts
`;
  const r1 = parseHlsManifest(fairplay, 'https://cdn.example/drm.m3u8');
  assert.equal(r1.drm, true);
  assert.match(r1.drmReason, /FairPlay|SAMPLE-AES/i);

  const widevine = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES-CTR,URI="data:text/plain;base64,AAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"
#EXTINF:6.0,
seg0.m4s
`;
  const r2 = parseHlsManifest(widevine, 'https://cdn.example/wv.m3u8');
  assert.equal(r2.drm, true);
  assert.match(r2.drmReason, /Widevine/i);
});

const DASH_MPD = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT1M30.5S" type="static">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <SegmentTemplate timescale="1000" duration="4000" startNumber="1" initialization="init-$RepresentationID$.mp4" media="chunk-$RepresentationID$-$Number%04d$.m4s"/>
      <Representation id="v1080" bandwidth="5000000" width="1920" height="1080" frameRate="30" codecs="avc1.640028"/>
      <Representation id="v720" bandwidth="2500000" width="1280" height="720" frameRate="30" codecs="avc1.4d401f"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="en" label="English">
      <Representation id="a_en" bandwidth="128000" codecs="mp4a.40.2">
        <BaseURL>https://audio-cdn.example/en.m4a</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="ja" label="Japanese">
      <Representation id="a_ja" bandwidth="128000" codecs="mp4a.40.2">
        <BaseURL>https://audio-cdn.example/ja.m4a</BaseURL>
      </Representation>
    </AdaptationSet>
    <AdaptationSet contentType="text" mimeType="text/vtt" lang="en" label="English Subs">
      <Representation id="s_en" bandwidth="1000">
        <BaseURL>subs/en.vtt</BaseURL>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

test('parseDashManifest extracts duration, video variants, multiple audio and subtitles across hosts', () => {
  const m = parseDashManifest(DASH_MPD, 'https://video-cdn.example/movie/manifest.mpd');
  assert.equal(m.drm, false);
  assert.equal(m.durationSeconds, 90.5);
  assert.equal(m.variants.length, 2);
  assert.equal(m.variants[0].id, 'v1080');
  assert.equal(m.variants[0].initUrl, 'https://video-cdn.example/movie/init-v1080.mp4');
  assert.equal(m.variants[0].segments[0].url, 'https://video-cdn.example/movie/chunk-v1080-0001.m4s');
  assert.equal(m.audioTracks.length, 2);
  assert.equal(m.audioTracks[0].url, 'https://audio-cdn.example/en.m4a');
  assert.equal(m.audioTracks[1].language, 'ja');
  assert.equal(m.subtitleTracks.length, 1);
  assert.equal(m.subtitleTracks[0].url, 'https://video-cdn.example/movie/subs/en.vtt');
});

test('parseDashManifest flags Widevine / PlayReady / CENC ContentProtection as drm=true', () => {
  const drmMpd = `<?xml version="1.0"?>
<MPD mediaPresentationDuration="PT10M">
  <Period>
    <AdaptationSet contentType="video">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>
      <Representation id="1" bandwidth="3000000" width="1920" height="1080"><BaseURL>v.mp4</BaseURL></Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
  const m = parseDashManifest(drmMpd, 'https://cdn.example/drm.mpd');
  assert.equal(m.drm, true);
  assert.match(m.drmReason, /Widevine/i);
});

test('parseHlsManifest distinguishes live sliding-window playlists from VOD playlists', () => {
  const liveHls = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:100
#EXTINF:4.0,
seg100.ts
#EXTINF:4.0,
seg101.ts
`;
  const live = parseHlsManifest(liveHls, 'https://live.example/ch1/live.m3u8');
  assert.equal(live.isLive, true);
  assert.equal(live.targetDuration, 4);

  const vodHls = `${liveHls}#EXT-X-ENDLIST\n`;
  const vod = parseHlsManifest(vodHls, 'https://live.example/ch1/vod.m3u8');
  assert.equal(vod.isLive, false);
});

test('parseDashManifest detects dynamic live MPDs and minimumUpdatePeriod', () => {
  const dynMpd = `<?xml version="1.0"?>
<MPD type="dynamic" minimumUpdatePeriod="PT2S">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <SegmentTemplate timescale="1000" initialization="init.mp4" media="seg-$Number$.m4s" startNumber="10">
        <SegmentTimeline><S t="0" d="2000" r="1"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="v1" bandwidth="2000000" width="1280" height="720"/>
    </AdaptationSet>
  </Period>
</MPD>`;
  const m = parseDashManifest(dynMpd, 'https://live.example/dash/live.mpd');
  assert.equal(m.isLive, true);
  assert.equal(m.refreshSeconds, 2);
  assert.equal(m.variants[0].segments.length, 2);
});

test('sniffManifestText detects extensionless HLS and DASH responses by body signature and preserves DRM detection', () => {
  const hls = sniffManifestText('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.jpg\n#EXT-X-ENDLIST', 'https://cdn.example/blob/9921');
  assert.equal(hls.streamType, 'hls');
  assert.equal(hls.drm, false);
  assert.equal(hls.segments[0].url, 'https://cdn.example/blob/seg1.jpg');

  const dash = sniffManifestText('<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT30S"><Period></Period></MPD>', 'https://cdn.example/data/x');
  assert.equal(dash.streamType, 'dash');
  assert.equal(dash.drm, false);

  assert.equal(sniffManifestText('{"ok": true}', 'https://cdn.example/api'), null);
});
