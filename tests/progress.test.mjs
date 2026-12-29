import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSegmentBars,
  appendSpeedSample,
  buildSparklineGeometry,
  computeDashboardMetrics,
} from '../extension/src/domain/progress.js';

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

test('appendSpeedSample clamps invalid values and caps rolling window length', () => {
  let hist = [];
  hist = appendSpeedSample(hist, -50, 3);
  hist = appendSpeedSample(hist, 1_000_000, 3);
  hist = appendSpeedSample(hist, Number.NaN, 3);
  hist = appendSpeedSample(hist, 2_500_000.6, 3);
  assert.deepEqual(hist, [1_000_000, 0, 2_500_001]);
});

test('buildSparklineGeometry produces bounded SVG coordinates for empty, single, and multi-point histories', () => {
  const empty = buildSparklineGeometry([]);
  assert.equal(empty.hasData, false);
  assert.equal(empty.linePoints, '');
  assert.equal(empty.areaPoints, '');
  assert.equal(empty.maxBps, 0);

  const single = buildSparklineGeometry([5_000_000], { width: 100, height: 24, pad: 2 });
  assert.equal(single.hasData, true);
  assert.equal(single.maxBps, 5_000_000);
  assert.equal(single.avgBps, 5_000_000);
  assert.equal(single.latestBps, 5_000_000);
  assert.equal(single.points.length, 2);
  assert.equal(single.points[0].x, 2);
  assert.equal(single.points[1].x, 98);

  const multi = buildSparklineGeometry([0, 5_000_000, 10_000_000], { width: 104, height: 24, pad: 2 });
  assert.equal(multi.hasData, true);
  assert.equal(multi.maxBps, 10_000_000);
  assert.equal(multi.avgBps, 5_000_000);
  assert.equal(multi.latestBps, 10_000_000);
  assert.equal(multi.points.length, 3);
  assert.equal(multi.points[0].y, 22);
  assert.equal(multi.points[1].y, 12);
  assert.equal(multi.points[2].y, 2);
  assert.ok(multi.areaPoints.includes('2,22'));
  assert.ok(multi.areaPoints.includes('102,22'));
});

test('computeDashboardMetrics aggregates throughput, queue states, and top hosters', () => {
  const jobs = [
    {
      id: 'j1',
      state: 'downloading',
      bytesDownloaded: 300_000_000,
      speedBps: 12_000_000,
      host: 'cdn1.example.org',
      hosterHost: 'streamhost.example',
    },
    {
      id: 'j2',
      state: 'paused',
      bytesDownloaded: 100_000_000,
      speedBps: 0,
      host: 'cdn2.example.org',
      pageHost: 'watch.example',
    },
    {
      id: 'j3',
      state: 'done',
      bytesDownloaded: 600_000_000,
      speedBps: 10_000_000,
      host: 'cdn1.example.org',
      hosterHost: 'streamhost.example',
    },
    {
      id: 'j4',
      state: 'failed',
      bytesDownloaded: 0,
      speedBps: 0,
      host: 'broken.example',
    },
  ];
  const m = computeDashboardMetrics(jobs, [8_000_000, 15_000_000, 12_000_000]);
  assert.equal(m.totalCount, 4);
  assert.equal(m.activeCount, 1);
  assert.equal(m.pausedCount, 1);
  assert.equal(m.doneCount, 1);
  assert.equal(m.failedCount, 1);
  assert.equal(m.totalBytesDownloaded, 1_000_000_000);
  assert.equal(m.currentAggregateBps, 12_000_000);
  assert.equal(m.peakAggregateBps, 15_000_000);
  assert.equal(m.hostBreakdown[0].host, 'streamhost.example');
  assert.equal(m.hostBreakdown[0].bytesDownloaded, 900_000_000);
  assert.equal(m.hostBreakdown[0].pct, 90);
  assert.equal(m.hostBreakdown[0].count, 2);
  assert.equal(m.hostBreakdown[0].activeBps, 12_000_000);
  assert.equal(m.speedChart.hasData, true);
});
