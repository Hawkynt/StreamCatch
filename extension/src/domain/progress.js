// Multi-segment progress bar, sparkline geometry, and downloads dashboard helpers (spec §8, §9).

function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function cleanBps(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function roundCoord(n) {
  return Math.round(n * 100) / 100;
}

export function normalizeSegmentBars(segmentStates, fallbackPct = 0, jobState = 'downloading') {
  if (Array.isArray(segmentStates) && segmentStates.length > 0) {
    return segmentStates.map((s, idx) => {
      const start = clamp01(s.start);
      const span = clamp01(s.span);
      const done = clamp01(s.done);
      return {
        index: idx,
        leftPct: Math.round(start * 10000) / 100,
        widthPct: Math.round(span * 10000) / 100,
        fillPct: Math.round(done * 10000) / 100,
        state: s.state || (done >= 1 ? 'done' : done > 0 ? 'active' : 'pending'),
      };
    });
  }

  const pct = Math.max(0, Math.min(100, Number(fallbackPct) || 0));
  return [{
    index: 0,
    leftPct: 0,
    widthPct: 100,
    fillPct: jobState === 'done' || jobState === 'recording' ? 100 : pct,
    state: jobState === 'done' ? 'done' : jobState === 'failed' ? 'error' : 'active',
  }];
}

export function appendSpeedSample(history, bps, maxPoints = 60) {
  const limit = Math.max(1, Math.floor(Number(maxPoints) || 60));
  const prior = Array.isArray(history) ? history.map(cleanBps) : [];
  prior.push(cleanBps(bps));
  return prior.length > limit ? prior.slice(prior.length - limit) : prior;
}

export function buildSparklineGeometry(samples, { width = 112, height = 26, pad = 2 } = {}) {
  const clean = Array.isArray(samples) ? samples.map(cleanBps) : [];
  const w = Math.max(8, Number(width) || 112);
  const h = Math.max(8, Number(height) || 26);
  const p = Math.max(0, Math.min(Math.min(w, h) / 4, Number(pad) || 0));
  const bottomY = roundCoord(h - p);
  const usableW = w - 2 * p;
  const usableH = Math.max(1, h - 2 * p);

  if (clean.length === 0) {
    return {
      width: w,
      height: h,
      pad: p,
      hasData: false,
      maxBps: 0,
      avgBps: 0,
      latestBps: 0,
      points: [],
      linePoints: '',
      areaPoints: '',
    };
  }

  let maxBps = 0;
  let sumBps = 0;
  for (const v of clean) {
    if (v > maxBps) maxBps = v;
    sumBps += v;
  }
  const avgBps = Math.round(sumBps / clean.length);
  const latestBps = clean[clean.length - 1];
  const hasData = maxBps > 0;
  const scaleMax = hasData ? maxBps : 1;

  const series = clean.length === 1 ? [clean[0], clean[0]] : clean;
  const stepX = series.length > 1 ? usableW / (series.length - 1) : 0;
  const points = series.map((val, idx) => {
    const x = roundCoord(p + idx * stepX);
    const y = roundCoord(bottomY - (val / scaleMax) * usableH);
    return { x, y, value: val };
  });

  const linePoints = points.map((pt) => `${pt.x},${pt.y}`).join(' ');
  const firstX = points[0].x;
  const lastX = points[points.length - 1].x;
  const areaPoints = `${firstX},${bottomY} ${linePoints} ${lastX},${bottomY}`;

  return {
    width: w,
    height: h,
    pad: p,
    hasData,
    maxBps,
    avgBps,
    latestBps,
    points,
    linePoints,
    areaPoints,
  };
}

const ACTIVE_STATES = new Set(['queued', 'probing', 'downloading', 'recording', 'muxing']);
const TRANSFER_STATES = new Set(['downloading', 'recording']);
const FAILED_STATES = new Set(['failed', 'cancelled']);

export function computeDashboardMetrics(jobs = [], globalHistory = []) {
  const list = Array.isArray(jobs) ? jobs : [];
  let activeCount = 0;
  let pausedCount = 0;
  let doneCount = 0;
  let failedCount = 0;
  let totalBytesDownloaded = 0;
  let currentAggregateBps = 0;

  const hostMap = new Map();

  for (const j of list) {
    if (!j || typeof j !== 'object') continue;
    const st = String(j.state || '');
    if (st === 'done') doneCount += 1;
    else if (st === 'paused') pausedCount += 1;
    else if (FAILED_STATES.has(st)) failedCount += 1;
    else if (ACTIVE_STATES.has(st)) activeCount += 1;

    const bytes = Math.max(0, Number(j.bytesDownloaded) || 0);
    totalBytesDownloaded += bytes;

    const liveBps = TRANSFER_STATES.has(st) ? cleanBps(j.speedBps) : 0;
    currentAggregateBps += liveBps;

    const hostKey = String(j.hosterHost || j.pageHost || j.host || 'unknown').toLowerCase();
    let entry = hostMap.get(hostKey);
    if (!entry) {
      entry = {
        host: hostKey,
        bytesDownloaded: 0,
        count: 0,
        activeCount: 0,
        activeBps: 0,
        sampleJob: j,
      };
      hostMap.set(hostKey, entry);
    }
    entry.bytesDownloaded += bytes;
    entry.count += 1;
    if (ACTIVE_STATES.has(st)) entry.activeCount += 1;
    entry.activeBps += liveBps;
    if (!entry.sampleJob?.faviconUrl && j.faviconUrl) entry.sampleJob = j;
  }

  const totalCount = list.length;
  const cleanHist = Array.isArray(globalHistory) ? globalHistory.map(cleanBps) : [];
  const speedChart = buildSparklineGeometry(cleanHist, { width: 420, height: 86, pad: 4 });
  const peakAggregateBps = Math.max(currentAggregateBps, speedChart.maxBps);
  const positiveHist = cleanHist.filter((v) => v > 0);
  const avgAggregateBps = positiveHist.length > 0
    ? Math.round(positiveHist.reduce((a, b) => a + b, 0) / positiveHist.length)
    : currentAggregateBps;

  const pctOfTotal = (n) => (totalCount > 0 ? Math.round((n / totalCount) * 1000) / 10 : 0);
  const statusBreakdown = [
    { key: 'done', label: 'Done', count: doneCount, pct: pctOfTotal(doneCount) },
    { key: 'active', label: 'Active', count: activeCount, pct: pctOfTotal(activeCount) },
    { key: 'paused', label: 'Paused', count: pausedCount, pct: pctOfTotal(pausedCount) },
    { key: 'failed', label: 'Failed / Cancelled', count: failedCount, pct: pctOfTotal(failedCount) },
  ];

  const hostBreakdown = [...hostMap.values()]
    .sort((a, b) => (b.bytesDownloaded - a.bytesDownloaded) || (b.activeBps - a.activeBps) || (b.count - a.count))
    .slice(0, 6)
    .map((h) => ({
      ...h,
      pct: totalBytesDownloaded > 0
        ? Math.round((h.bytesDownloaded / totalBytesDownloaded) * 1000) / 10
        : (totalCount > 0 ? Math.round((h.count / totalCount) * 1000) / 10 : 0),
    }));

  return {
    totalCount,
    activeCount,
    pausedCount,
    doneCount,
    failedCount,
    totalBytesDownloaded,
    currentAggregateBps,
    peakAggregateBps,
    avgAggregateBps,
    statusBreakdown,
    hostBreakdown,
    speedChart,
  };
}
