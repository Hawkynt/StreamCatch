import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOpaqueStreamId,
  cleanTabTitle,
  sanitizeFilename,
  deriveFilename,
} from '../extension/src/domain/naming.js';

test('isOpaqueStreamId recognizes generic manifest names, UUIDs, numeric IDs and hex hashes', () => {
  assert.equal(isOpaqueStreamId('index'), true);
  assert.equal(isOpaqueStreamId('master'), true);
  assert.equal(isOpaqueStreamId('playlist'), true);
  assert.equal(isOpaqueStreamId('videoplayback'), true);
  assert.equal(isOpaqueStreamId('chunklist_b2500000'), true);
  assert.equal(isOpaqueStreamId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(isOpaqueStreamId('938471293847'), true);
  assert.equal(isOpaqueStreamId('a9f4c28e11b0d7e39c21'), true);
  assert.equal(isOpaqueStreamId('seg_00042'), true);

  assert.equal(isOpaqueStreamId('Big Buck Bunny 1080p'), false);
  assert.equal(isOpaqueStreamId('Episode 04 - The Summit'), false);
});

test('cleanTabTitle removes notification counts and trailing site suffixes', () => {
  assert.equal(cleanTabTitle('(2) Building a Compiler in Rust - YouTube', 'www.youtube.com'), 'Building a Compiler in Rust');
  assert.equal(cleanTabTitle('Mountain Timelapse | Vimeo', 'vimeo.com'), 'Mountain Timelapse');
  assert.equal(cleanTabTitle('Lecture 7 — Example University', 'example.edu'), 'Lecture 7');
  assert.equal(cleanTabTitle('Part 1 - Introduction', 'unknown.org'), 'Part 1 - Introduction');
});

test('sanitizeFilename handles illegal characters, trailing dots and Windows reserved device names', () => {
  assert.equal(sanitizeFilename('A/B: C*D?"E<F>G|H'), 'A-B- C-D-E-F-G-H');
  assert.equal(sanitizeFilename('  ...hello world...  '), 'hello world');
  assert.equal(sanitizeFilename('CON'), 'CON_');
  assert.equal(sanitizeFilename('lpt1'), 'lpt1_');
  assert.equal(sanitizeFilename('nul'), 'nul_');
  assert.ok(sanitizeFilename('x'.repeat(250)).length <= 180);
});

test('deriveFilename prefers page metadata and tab title over opaque stream IDs', () => {
  const fromMeta = deriveFilename({
    pageMeta: { ogTitle: 'Alpine Documentary: Winter' },
    tabTitle: 'Alpine Documentary - ExampleTV',
    url: 'https://cdn.example/a9f4c28e11b0d7e3/master.m3u8',
    domain: 'exampletv.org',
    resolution: '1080p',
    template: '{title} [{resolution}]',
  });
  assert.equal(fromMeta, 'Alpine Documentary- Winter [1080p]');

  const fromTab = deriveFilename({
    tabTitle: 'Rust Async Deep Dive - YouTube',
    url: 'https://rr1---sn.googlevideo.com/videoplayback?id=12345',
    domain: 'www.youtube.com',
    template: '{title}',
  });
  assert.equal(fromTab, 'Rust Async Deep Dive');

  const fallback = deriveFilename({
    tabTitle: '',
    url: 'https://cdn.example/index.m3u8',
    domain: 'cdn.example',
    now: new Date('2026-12-28T20:15:00Z'),
  });
  assert.equal(fallback, 'cdn.example-2026-12-28-2015');
});
