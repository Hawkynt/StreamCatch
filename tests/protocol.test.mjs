import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDownloadJob, COMPANION_HEADER, DEFAULT_PORT } from '../extension/src/domain/protocol.js';

test('protocol constants match specification', () => {
  assert.equal(COMPANION_HEADER, 'X-StreamCatch');
  assert.equal(DEFAULT_PORT, 8770);
});

test('validateDownloadJob accepts valid multi-audio/multi-subtitle MKV and MP4 jobs', () => {
  const ok = validateDownloadJob({
    container: 'mkv',
    filename: 'Alpine Documentary',
    video: { url: 'https://cdn1.example/v1080.m3u8', type: 'hls' },
    audio: [
      { url: 'https://cdn2.example/en.m3u8', type: 'hls', language: 'en', title: 'English' },
      { url: 'https://cdn2.example/de.m3u8', type: 'hls', language: 'de', title: 'Deutsch' },
    ],
    subtitles: [
      { url: 'https://cdn3.example/en.vtt', format: 'vtt', language: 'en', title: 'English' },
    ],
    connections: 8,
  });
  assert.equal(ok.valid, true);
});

test('validateDownloadJob refuses DRM streams, empty track selections, invalid containers and path traversal', () => {
  const drm = validateDownloadJob({
    container: 'mkv',
    filename: 'Protected',
    drm: true,
    video: { url: 'https://cdn.example/drm.mpd', type: 'dash', drm: true },
  });
  assert.equal(drm.valid, false);
  assert.match(drm.error, /DRM/i);

  const empty = validateDownloadJob({ container: 'mp4', filename: 'Empty' });
  assert.equal(empty.valid, false);
  assert.match(empty.error, /track/i);

  const badContainer = validateDownloadJob({
    container: 'avi',
    filename: 'Test',
    video: { url: 'https://cdn.example/v.mp4', type: 'progressive' },
  });
  assert.equal(badContainer.valid, false);
  assert.match(badContainer.error, /container/i);

  const traversal = validateDownloadJob({
    container: 'mkv',
    filename: '../../etc/passwd',
    video: { url: 'https://cdn.example/v.mp4', type: 'progressive' },
  });
  assert.equal(traversal.valid, false);
  assert.match(traversal.error, /filename/i);
});
