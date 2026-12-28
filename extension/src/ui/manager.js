// Full track picker and concurrent download queue manager (live + demo mode).
const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_DATA = {
  suggestedFilename: 'Alpine Winter Documentary',
  companion: { ok: true, version: '0.1.0', ffmpeg: true, ytdlp: true },
  stream: {
    url: 'https://cdn1.example.org/alpine/master.m3u8',
    streamType: 'hls',
    drm: false,
    variants: [
      { id: 'v2160', width: 3840, height: 2160, frameRate: 60, bandwidth: 16200000, codecs: 'av01.0.12M.08', url: 'https://cdn1.example.org/alpine/2160p.m3u8' },
      { id: 'v1080', width: 1920, height: 1080, frameRate: 60, bandwidth: 6400000, codecs: 'avc1.64002a', url: 'https://cdn1.example.org/alpine/1080p.m3u8' },
      { id: 'v720', width: 1280, height: 720, frameRate: 30, bandwidth: 2800000, codecs: 'avc1.4d401f', url: 'https://cdn1.example.org/alpine/720p.m3u8' },
    ],
    audioTracks: [
      { id: 'a_en', language: 'eng', name: 'English (5.1 Surround)', channels: '6', codec: 'mp4a.40.2', default: true, url: 'https://cdn2.example.org/alpine/audio-en.m3u8' },
      { id: 'a_de', language: 'deu', name: 'Deutsch (Stereo)', channels: '2', codec: 'mp4a.40.2', default: false, url: 'https://cdn2.example.org/alpine/audio-de.m3u8' },
      { id: 'a_fr', language: 'fra', name: 'Français (Stereo)', channels: '2', codec: 'mp4a.40.2', default: false, url: 'https://cdn2.example.org/alpine/audio-fr.m3u8' },
    ],
    subtitleTracks: [
      { id: 's_en', language: 'eng', name: 'English CC', format: 'vtt', default: true, url: 'https://cdn3.example.org/alpine/subs-en.vtt' },
      { id: 's_de', language: 'deu', name: 'Deutsch', format: 'vtt', default: false, url: 'https://cdn3.example.org/alpine/subs-de.vtt' },
      { id: 's_es', language: 'spa', name: 'Español', format: 'vtt', default: false, url: 'https://cdn3.example.org/alpine/subs-es.vtt' },
    ],
  },
  jobs: [
    {
      id: 'job_a1',
      filename: 'Alpine Winter Documentary',
      container: 'mkv',
      state: 'downloading',
      bytesDownloaded: 312_000_000,
      totalBytes: 480_000_000,
      segmentsDone: 142,
      segmentsTotal: 220,
      speedBps: 18_400_000,
      etaSeconds: 9,
    },
    {
      id: 'job_a2',
      filename: 'Rust Async Deep Dive',
      container: 'mp4',
      state: 'done',
      bytesDownloaded: 194_000_000,
      totalBytes: 194_000_000,
      segmentsDone: 88,
      segmentsTotal: 88,
      speedBps: 14_100_000,
      outputPath: '/home/user/Downloads/StreamCatch/Rust Async Deep Dive.mp4',
    },
  ],
};

let activeStream = null;

function fmtRate(bps) {
  if (!bps) return '0 B/s';
  if (bps >= 1048576) return `${(bps / 1048576).toFixed(1)} MiB/s`;
  return `${Math.round(bps / 1024)} KiB/s`;
}

function fmtSize(b) {
  if (!b) return '0 B';
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GiB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MiB`;
  return `${Math.round(b / 1024)} KiB`;
}

function renderTracks(stream) {
  activeStream = stream;
  const vBox = document.getElementById('video-tracks');
  const aBox = document.getElementById('audio-tracks');
  const sBox = document.getElementById('sub-tracks');
  vBox.innerHTML = '';
  aBox.innerHTML = '';
  sBox.innerHTML = '';

  const variants = stream?.variants?.length
    ? stream.variants
    : (stream?.url ? [{ id: 'direct', width: 0, height: 0, bandwidth: 0, codecs: stream.streamType, url: stream.url }] : []);

  variants.forEach((v, i) => {
    const lbl = document.createElement('label');
    lbl.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'radio';
    inp.name = 'video';
    inp.value = String(i);
    inp.checked = i === 0;
    const text = document.createElement('span');
    text.textContent = v.height ? `${v.width}×${v.height}${v.frameRate ? ` @ ${v.frameRate}fps` : ''}` : 'Direct stream';
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [v.codecs, v.bandwidth ? `${Math.round(v.bandwidth / 1000)} kbps` : ''].filter(Boolean).join(' · ');
    lbl.append(inp, text, meta);
    vBox.appendChild(lbl);
  });

  (stream?.audioTracks || []).forEach((a, i) => {
    const lbl = document.createElement('label');
    lbl.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.audioIdx = String(i);
    inp.checked = Boolean(a.default || i < 2);
    const text = document.createElement('span');
    text.textContent = a.name || a.language || `Audio ${i + 1}`;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [a.language, a.channels ? `${a.channels}ch` : '', a.codec].filter(Boolean).join(' · ');
    lbl.append(inp, text, meta);
    aBox.appendChild(lbl);
  });
  if (!stream?.audioTracks?.length) {
    aBox.innerHTML = '<div class="muted">Muxed audio in video stream (or none detected)</div>';
  }

  (stream?.subtitleTracks || []).forEach((s, i) => {
    const lbl = document.createElement('label');
    lbl.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.subIdx = String(i);
    inp.checked = Boolean(s.default || i === 0);
    const text = document.createElement('span');
    text.textContent = s.name || s.language || `Subtitle ${i + 1}`;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = [s.language, (s.format || 'vtt').toUpperCase()].filter(Boolean).join(' · ');
    lbl.append(inp, text, meta);
    sBox.appendChild(lbl);
  });
  if (!stream?.subtitleTracks?.length) {
    sBox.innerHTML = '<div class="muted">No subtitle tracks detected</div>';
  }
}

function renderJobs(jobs) {
  const box = document.getElementById('jobs');
  box.innerHTML = '';
  if (!jobs?.length) {
    box.innerHTML = '<div class="muted">No downloads yet.</div>';
    return;
  }
  for (const j of jobs) {
    const row = document.createElement('div');
    row.className = 'job-row';
    const pct = j.state === 'done'
      ? 100
      : (j.totalBytes > 0 ? Math.min(100, Math.round((j.bytesDownloaded / j.totalBytes) * 100))
        : (j.segmentsTotal > 0 ? Math.min(100, Math.round((j.segmentsDone / j.segmentsTotal) * 100)) : 0));

    const top = document.createElement('div');
    top.className = 'top';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${j.filename}.${j.container}`;
    const badge = document.createElement('span');
    badge.className = `badge ${j.state === 'done' ? 'mp4' : j.state === 'failed' ? 'drm' : j.state === 'recording' ? 'live' : ''}`;
    badge.textContent = j.state === 'recording' ? 'LIVE REC' : j.state;
    top.append(name, badge);
    if (j.state === 'recording') {
      const stopBtn = document.createElement('button');
      stopBtn.className = 'btn sm';
      stopBtn.textContent = 'Stop & Save';
      stopBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'stopJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs);
      };
      top.appendChild(stopBtn);
    }
    if (j.state === 'queued' || j.state === 'downloading' || j.state === 'recording') {
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn sm danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs);
      };
      top.appendChild(cancelBtn);
    }
    row.appendChild(top);

    const bar = document.createElement('div');
    bar.className = 'progress-bar';
    const fill = document.createElement('span');
    fill.style.width = `${j.state === 'recording' ? 100 : pct}%`;
    bar.appendChild(fill);
    row.appendChild(bar);

    const info = document.createElement('div');
    info.className = 'muted';
    info.textContent = j.state === 'done'
      ? `${fmtSize(j.bytesDownloaded)} · saved to ${j.outputPath || 'Downloads'}`
      : j.state === 'failed'
        ? `Error: ${j.error}`
        : j.state === 'recording'
          ? `Recording live · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone} segs · ${fmtRate(j.speedBps)}`
          : `${pct}% · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone}/${j.segmentsTotal || '?'} segs · ${fmtRate(j.speedBps)}${j.etaSeconds ? ` · ETA ${j.etaSeconds}s` : ''}`;
    row.appendChild(info);
    box.appendChild(row);
  }
}

async function initLive() {
  const qs = new URLSearchParams(location.search);
  const tabId = qs.get('tabId') ? parseInt(qs.get('tabId'), 10) : undefined;
  const streamUrl = qs.get('stream');

  const state = await api.runtime.sendMessage({ type: 'getTabState', tabId });
  document.getElementById('filename').value = state?.suggestedFilename || 'stream';
  document.getElementById('container').value = state?.settings?.defaultContainer || 'mkv';
  document.getElementById('connections').value = state?.settings?.connections || 8;

  const dot = document.getElementById('dot');
  dot.className = state?.companion?.ok ? 'dot on' : 'dot off';
  document.getElementById('companion-label').textContent = state?.companion?.ok
    ? `Companion v${state.companion.version}`
    : 'Companion offline';

  let chosen = (state?.accepted || []).find((s) => s.url === streamUrl) || state?.accepted?.[0];
  if (chosen && state?.companion?.ok && (!chosen.variants?.length) && (chosen.streamType === 'hls' || chosen.streamType === 'dash')) {
    const probed = await api.runtime.sendMessage({ type: 'probeStream', tabId, url: chosen.url, headers: chosen.headers });
    if (probed?.ok) chosen = { ...chosen, ...probed };
  }
  renderTracks(chosen || {});

  const jobsRes = await api.runtime.sendMessage({ type: 'getJobs' });
  if (jobsRes?.ok) renderJobs(jobsRes.jobs);
}

document.getElementById('start-btn').addEventListener('click', async () => {
  if (!api || !activeStream) return;
  if (activeStream.drm) {
    document.getElementById('status').textContent = 'DRM-protected streams cannot be downloaded.';
    return;
  }
  const vIdx = parseInt(document.querySelector('input[name="video"]:checked')?.value || '0', 10);
  const variants = activeStream.variants?.length ? activeStream.variants : [{ url: activeStream.url, type: activeStream.streamType }];
  const video = variants[vIdx] ? { ...variants[vIdx], type: variants[vIdx].type || activeStream.streamType } : null;
  const audio = [...document.querySelectorAll('input[data-audio-idx]:checked')].map((el) => activeStream.audioTracks[parseInt(el.dataset.audioIdx, 10)]);
  const subtitles = [...document.querySelectorAll('input[data-sub-idx]:checked')].map((el) => activeStream.subtitleTracks[parseInt(el.dataset.subIdx, 10)]);

  const job = {
    container: document.getElementById('container').value,
    filename: document.getElementById('filename').value.trim() || 'stream',
    connections: parseInt(document.getElementById('connections').value, 10) || 8,
    headers: activeStream.headers || {},
    video,
    audio,
    subtitles,
  };
  const res = await api.runtime.sendMessage({ type: 'startDownload', job });
  document.getElementById('status').textContent = res?.ok ? `Queued ${job.filename}.${job.container}` : `Error: ${res?.error}`;
  const jobsRes = await api.runtime.sendMessage({ type: 'getJobs' });
  if (jobsRes?.ok) renderJobs(jobsRes.jobs);
});

document.getElementById('refresh-btn').addEventListener('click', () => api && initLive());

if (api) {
  initLive();
  setInterval(async () => {
    const r = await api.runtime.sendMessage({ type: 'getJobs' });
    if (r?.ok) renderJobs(r.jobs);
  }, 1500);
} else {
  document.getElementById('dot').className = 'dot on';
  document.getElementById('companion-label').textContent = 'Companion v0.1.0 · FFmpeg · yt-dlp';
  document.getElementById('filename').value = DEMO_DATA.suggestedFilename;
  renderTracks(DEMO_DATA.stream);
  renderJobs(DEMO_DATA.jobs);
}
