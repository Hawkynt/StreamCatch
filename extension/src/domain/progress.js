// Multi-segment progress bar geometry helper (spec §8, §9).

function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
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
