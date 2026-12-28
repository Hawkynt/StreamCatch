import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBadgeState,
  isDocumentNavigation,
  claimedUrlSetFromJobs,
  excludeClaimedStreams,
} from '../extension/src/domain/badge.js';

test('computeBadgeState formats live stream counts, 99+ cap, DRM-only and empty states', () => {
  assert.deepEqual(computeBadgeState([]), {
    text: '',
    color: '#0EA5E9',
    textColor: '#FFFFFF',
    title: 'StreamCatch — no streams detected',
  });

  const three = computeBadgeState([
    { drm: false },
    { drm: false },
    { drm: false },
    { drm: true },
  ]);
  assert.equal(three.text, '3');
  assert.equal(three.color, '#0EA5E9');
  assert.equal(three.textColor, '#FFFFFF');
  assert.match(three.title, /3 streams/);

  const single = computeBadgeState([{ drm: false }]);
  assert.equal(single.text, '1');
  assert.match(single.title, /1 stream\b/);

  const many = computeBadgeState(Array.from({ length: 120 }, () => ({ drm: false })));
  assert.equal(many.text, '99+');

  const drmOnly = computeBadgeState([{ drm: true, drmReason: 'Widevine' }]);
  assert.equal(drmOnly.text, 'DRM');
  assert.equal(drmOnly.color, '#64748B');
  assert.match(drmOnly.title, /DRM/i);
});

test('isDocumentNavigation preserves streams on hash/fragment changes and resets on path/host changes', () => {
  assert.equal(
    isDocumentNavigation('https://site.example/watch/123', 'https://site.example/watch/123#t=45'),
    false,
  );
  assert.equal(
    isDocumentNavigation('https://site.example/watch/123#a', 'https://site.example/watch/123#b'),
    false,
  );
  assert.equal(
    isDocumentNavigation('https://site.example/watch/123', 'https://site.example/watch/456'),
    true,
  );
  assert.equal(
    isDocumentNavigation('https://site.example/watch?v=1', 'https://site.example/watch?v=2'),
    true,
  );
  assert.equal(
    isDocumentNavigation('https://a.example/page', 'https://b.example/page'),
    true,
  );
});

test('excludeClaimedStreams hides downloading/queued/done streams and brings them back when cancelled', () => {
  const streams = [
    { url: 'https://cdn.example/ep1/master.m3u8', drm: false },
    { url: 'https://cdn.example/ep2/master.m3u8', drm: false },
    { url: 'https://cdn.example/ep3/master.m3u8', drm: false },
    { url: 'https://cdn.example/ep4/master.m3u8', drm: false },
  ];
  const jobs = [
    { id: 'j1', sourceUrl: 'https://cdn.example/ep1/master.m3u8', state: 'downloading' },
    { id: 'j2', sourceUrl: 'https://cdn.example/ep2/master.m3u8', state: 'done' },
    { id: 'j3', sourceUrl: 'https://cdn.example/ep3/master.m3u8', state: 'cancelled' },
  ];
  const claimed = claimedUrlSetFromJobs(jobs, new Map());
  const visible = excludeClaimedStreams(streams, claimed);
  assert.deepEqual(
    visible.map((s) => s.url),
    ['https://cdn.example/ep3/master.m3u8', 'https://cdn.example/ep4/master.m3u8'],
  );
  // Badge count reflects only unclaimed streams (2 instead of 4)
  assert.equal(computeBadgeState(visible).text, '2');

  // If ep1 is subsequently cancelled, it returns to the visible list immediately
  const afterCancel = claimedUrlSetFromJobs(
    [{ ...jobs[0], state: 'cancelled' }, jobs[1], jobs[2]],
    new Map([['https://cdn.example/ep1/master.m3u8', { jobId: 'j1' }]]),
  );
  const restored = excludeClaimedStreams(streams, afterCancel);
  assert.equal(restored.some((s) => s.url === 'https://cdn.example/ep1/master.m3u8'), true);
});
