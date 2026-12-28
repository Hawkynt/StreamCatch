import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyStream,
  extractRelevantHeaders,
  parseContentRangeTotal,
  mergeCandidate,
} from '../extension/src/domain/streams.js';

test('classifies HLS, DASH, progressive video, audio, subtitle and raw segment URLs', () => {
  assert.equal(classifyStream('https://cdn.example/video/master.m3u8?token=abc', '').streamType, 'hls');
  assert.equal(classifyStream('https://cdn.example/live', 'application/vnd.apple.mpegurl; charset=utf-8').streamType, 'hls');
  assert.equal(classifyStream('https://cdn.example/manifest.mpd', '').streamType, 'dash');
  assert.equal(classifyStream('https://cdn.example/stream', 'application/dash+xml').streamType, 'dash');
  assert.equal(classifyStream('https://cdn.example/movie.mp4', 'video/mp4').streamType, 'progressive');
  assert.equal(classifyStream('https://cdn.example/track.m4a', 'audio/mp4').streamType, 'audio');
  assert.equal(classifyStream('https://cdn.example/en.vtt', 'text/vtt').streamType, 'subtitle');
  assert.equal(classifyStream('https://cdn.example/seg_0001.ts', 'video/mp2t').streamType, 'segment');
  assert.equal(classifyStream('https://cdn.example/chunk-12.m4s', 'video/iso.segment').streamType, 'segment');
  assert.equal(classifyStream('https://cdn.example/style.css', 'text/css'), null);
  assert.equal(classifyStream('https://cdn.example/logo.png', 'image/png'), null);
});

test('extractRelevantHeaders keeps only playback-relevant headers', () => {
  const headers = extractRelevantHeaders([
    { name: 'Cookie', value: 'sid=123' },
    { name: 'Referer', value: 'https://site.example/watch' },
    { name: 'Origin', value: 'https://site.example' },
    { name: 'User-Agent', value: 'Mozilla/5.0' },
    { name: 'Authorization', value: 'Bearer tok' },
    { name: 'X-Custom-Trace', value: 'secret' },
    { name: 'Accept-Language', value: 'en-US' },
  ]);
  assert.deepEqual(headers, {
    Cookie: 'sid=123',
    Referer: 'https://site.example/watch',
    Origin: 'https://site.example',
    'User-Agent': 'Mozilla/5.0',
    Authorization: 'Bearer tok',
  });
});

test('parseContentRangeTotal extracts total size from Content-Range header', () => {
  assert.equal(parseContentRangeTotal('bytes 0-1048575/52428800'), 52428800);
  assert.equal(parseContentRangeTotal('bytes 0-1023/*'), null);
  assert.equal(parseContentRangeTotal('invalid'), null);
});

test('mergeCandidate updates size and headers without losing earlier metadata', () => {
  const existing = {
    id: 'c1',
    url: 'https://cdn.example/video.mp4',
    streamType: 'progressive',
    sizeBytes: 0,
    headers: { Referer: 'https://site.example/' },
    firstSeen: 100,
    lastSeen: 100,
  };
  const merged = mergeCandidate(existing, {
    sizeBytes: 10_000_000,
    headers: { Cookie: 'a=1' },
    lastSeen: 250,
  });
  assert.equal(merged.sizeBytes, 10_000_000);
  assert.deepEqual(merged.headers, { Referer: 'https://site.example/', Cookie: 'a=1' });
  assert.equal(merged.firstSeen, 100);
  assert.equal(merged.lastSeen, 250);
});
