import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSegmentBars } from '../extension/src/domain/progress.js';

test('normalizeSegmentBars preserves explicit start/span/done slices for multi-segment jobs', () => {
  const bars = normalizeSegmentBars([
    { start: 0, span: 0.25, done: 1, state: 'done' },
    { start: 0.25, span: 0.25, done: 0.6, state: 'active' },
    { start: 0.5, span: 0.25, done: 0.2, state: 'active' },
    { start: 0.75, span: 0.25, done: 0, state: 'pending' },
  ]);
  assert.equal(bars.length, 4);
  assert.equal(bars[0].leftPct, 0);
  assert.equal(bars[0].widthPct, 25);
  assert.equal(bars[0].fillPct, 100);
  assert.equal(bars[1].leftPct, 25);
  assert.equal(bars[1].fillPct, 60);
  assert.equal(bars[3].fillPct, 0);
});

test('normalizeSegmentBars clamps out-of-range values and falls back cleanly when no segments reported', () => {
  const clamped = normalizeSegmentBars([{ start: 0, span: 1, done: 1.5, state: 'active' }]);
  assert.equal(clamped[0].fillPct, 100);

  const fallback = normalizeSegmentBars([], 42, 'downloading');
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].leftPct, 0);
  assert.equal(fallback[0].widthPct, 100);
  assert.equal(fallback[0].fillPct, 42);
});
