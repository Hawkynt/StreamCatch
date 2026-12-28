// Toolbar popup controller (live extension mode + deterministic demo mode for screenshots).
import { DEFAULT_PREFERENCES, pickPreferredVariant, pickPreferredTracks } from '../domain/preferences.js';
import { deriveSimilarDomainRule } from '../domain/filters.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_STATE = {
  tab: { id: 1, url: 'https://video.example.org/watch/alpine-winter', title: 'Alpine Winter Documentary - ExampleTV' },
  host: 'video.example.org',
  suggestedFilename: 'Alpine Winter Documentary',
  effective: { matchedPattern: '*.example.org', minSizeBytes: 524288, minDurationSeconds: 15, minHeight: 240, autoDownload: true },
  companion: { ok: true, version: '0.1.0', ffmpeg: true, ytdlp: true, activeJobs: 2 },
  demoJobs: [
    { id: 'j1', filename: 'Alpine Winter Documentary', state: 'downloading', speedBps: 18_400_000 },
    { id: 'j2', filename: 'Episode 02', state: 'queued', speedBps: 0 },
  ],
  settings: { port: 8770, defaultContainer: 'mkv', connections: 8 },
  accepted: [
    {
      id: 'd1',
      url: 'https://cdn1.example.org/alpine/master.m3u8',
      streamType: 'hls',
      durationSeconds: 2640,
      drm: false,
      variants: [{ width: 1920, height: 1080, bandwidth: 6200000, codecs: 'avc1' }],
      audioTracks: [{ language: 'en', name: 'English' }, { language: 'de', name: 'Deutsch' }],
      subtitleTracks: [{ language: 'en', name: 'English' }, { language: 'es', name: 'Español' }],
    },
    {
      id: 'd2',
      url: 'https://cdn2.example.org/alpine/trailer-4k.mpd',
      streamType: 'dash',
      durationSeconds: 148,
      drm: false,
      variants: [{ width: 3840, height: 2160, bandwidth: 14500000, codecs: 'vp9' }],
      audioTracks: [{ language: 'en', name: 'English 5.1' }],
      subtitleTracks: [],
    },
    {
      id: 'd3',
      url: 'https://cdn3.example.org/licensed/stream.mpd',
      streamType: 'dash',
      durationSeconds: 5400,
      drm: true,
      drmReason: 'Widevine DRM',
      variants: [],
      audioTracks: [],
      subtitleTracks: [],
    },
  ],
  filtered: [
    {
      id: 'f1',
      url: 'https://ads.doubleclick.net/video/preroll.mp4',
      streamType: 'progressive',
      filterReason: 'matched blocked pattern: doubleclick\\.net',
    },
    {
      id: 'f2',
      url: 'https://cdn1.example.org/bumper.mp4',
      streamType: 'progressive',
      sizeBytes: 94000,
      filterReason: 'below minimum size (92 KiB < 512 KiB)',
    },
  ],
};

let currentState = null;
let openCtxMenu = null;

function closeContextMenu() {
  if (openCtxMenu) {
    openCtxMenu.remove();
    openCtxMenu = null;
  }
}

document.addEventListener('click', closeContextMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeContextMenu(); });

function showStreamContextMenu(event, stream) {
  event.preventDefault();
  closeContextMenu();
  const host = currentState?.host || '';
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';

  const addItem = (label, onClick) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = (e) => {
      e.stopPropagation();
      closeContextMenu();
      onClick();
    };
    menu.appendChild(b);
  };

  addItem(host ? `Filter ${host} to similar items only…` : 'Filter domain to similar items only…', () => {
    const draft = deriveSimilarDomainRule(stream);
    if (api) {
      api.runtime.sendMessage({
        type: 'openManager',
        tabId: currentState?.tab?.id,
        view: 'filters',
        domain: host,
        draft,
      });
    } else {
      setStatus(`Draft rule: ${JSON.stringify(draft)}`);
    }
  });

  if (host) {
    addItem(`Edit filter rule for ${host}…`, () => {
      api?.runtime.sendMessage({
        type: 'openManager',
        tabId: currentState?.tab?.id,
        view: 'filters',
        domain: host,
      });
    });
  }

  addItem('Copy stream URL', () => {
    navigator.clipboard?.writeText(stream.url).then(() => setStatus('Stream URL copied.')).catch(() => {});
  });

  document.body.appendChild(menu);
  const maxX = Math.max(8, window.innerWidth - menu.offsetWidth - 8);
  const maxY = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
  menu.style.left = `${Math.min(event.clientX, maxX)}px`;
  menu.style.top = `${Math.min(event.clientY, maxY)}px`;
  openCtxMenu = menu;
}

function fmtDuration(sec) {
  if (!sec || sec <= 0) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GiB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

function badgeClass(type, drm) {
  if (drm) return 'badge drm';
  if (type === 'dash') return 'badge dash';
  if (type === 'progressive') return 'badge mp4';
  if (type === 'extractor') return 'badge yt';
  return 'badge';
}

function setStatus(msg) {
  document.getElementById('status').textContent = msg || '';
}

function renderMiniQueue(jobs) {
  const el = document.getElementById('mini-queue');
  if (!el) return;
  const list = Array.isArray(jobs) ? jobs : [];
  const active = list.filter((j) => ['queued', 'probing', 'downloading', 'recording', 'muxing'].includes(j.state));
  if (active.length === 0) {
    el.innerHTML = '';
    return;
  }
  const bps = active.reduce((acc, j) => acc + (j.speedBps || 0), 0);
  const rate = bps >= 1048576 ? `${(bps / 1048576).toFixed(1)} MiB/s` : (bps > 0 ? `${Math.round(bps / 1024)} KiB/s` : 'starting…');
  el.innerHTML = `<span class="badge">QUEUE</span><span>${active.length} active · ${rate}</span><span class="spacer"></span>`;
  const btn = document.createElement('button');
  btn.className = 'btn sm secondary';
  btn.textContent = 'Open queue →';
  btn.onclick = () => api?.runtime.sendMessage({ type: 'openManager', tabId: currentState?.tab?.id, view: 'downloads' });
  el.appendChild(btn);
}

function render(state) {
  currentState = state;
  document.getElementById('filename-preview').textContent = `Save as: ${state.suggestedFilename || 'stream'}`;
  document.getElementById('filtered-count').textContent = String((state.filtered || []).length);
  const filterBtn = document.getElementById('filter-domain');
  if (filterBtn) {
    filterBtn.textContent = state.host ? `Filter ${state.host}…` : 'Filter domain…';
    filterBtn.title = state.effective?.matchedPattern
      ? `Active rule: ${state.effective.matchedPattern} — click to edit`
      : 'Create or edit a filter rule for this domain';
  }
  const autoBtn = document.getElementById('auto-domain');
  if (autoBtn) {
    const isAuto = Boolean(state.effective?.autoDownload);
    autoBtn.textContent = isAuto ? 'Auto: ON' : 'Auto: Off';
    autoBtn.className = `btn sm ${isAuto ? 'auto-on' : 'secondary'}`;
    autoBtn.disabled = !state.host;
  }
  if (state.demoJobs) renderMiniQueue(state.demoJobs);

  const dot = document.getElementById('dot');
  const label = document.getElementById('companion-label');
  if (state.companion?.ok) {
    dot.className = 'dot on';
    label.textContent = `Companion v${state.companion.version}${state.companion.ffmpeg ? ' · FFmpeg' : ' · no FFmpeg'}`;
  } else {
    dot.className = 'dot off';
    label.textContent = 'Companion offline (run install-host to autostart)';
  }
  document.getElementById('port').value = state.settings?.port || 8770;

  const list = document.getElementById('stream-list');
  list.innerHTML = '';
  const showFiltered = document.getElementById('show-filtered').checked;
  const items = showFiltered
    ? [...(state.accepted || []), ...(state.filtered || []).map((f) => ({ ...f, _isFiltered: true }))]
    : (state.accepted || []);

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '12px 4px';
    empty.textContent = 'No matching streams detected on this tab yet. Play the video or click Probe page.';
    list.appendChild(empty);
    return;
  }

  for (const s of items) {
    const card = document.createElement('div');
    card.className = `stream-card${s.drm ? ' drm' : ''}`;
    card.title = 'Right-click to filter this domain to similar items only';
    card.addEventListener('contextmenu', (ev) => showStreamContextMenu(ev, s));

    const top = document.createElement('div');
    top.className = 'row';
    const b = document.createElement('span');
    b.className = badgeClass(s.streamType, s.drm);
    b.textContent = s.drm ? 'DRM (unsupported)' : (s.streamType || 'stream').toUpperCase();
    top.appendChild(b);

    if (s.isLive && !s.drm) {
      const liveBadge = document.createElement('span');
      liveBadge.className = 'badge live';
      liveBadge.textContent = 'LIVE';
      top.appendChild(liveBadge);
    }
    if (s.autoQueued) {
      const autoB = document.createElement('span');
      autoB.className = 'badge mp4';
      autoB.textContent = 'AUTO';
      top.appendChild(autoB);
    }

    const best = s.variants?.[0];
    const parts = [];
    if (best?.height) parts.push(`${best.height}p`);
    if (s.durationSeconds) parts.push(fmtDuration(s.durationSeconds));
    if (s.sizeBytes) parts.push(fmtSize(s.sizeBytes));
    if (s.audioTracks?.length) parts.push(`${s.audioTracks.length} audio`);
    if (s.subtitleTracks?.length) parts.push(`${s.subtitleTracks.length} subs`);

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = parts.join(' · ') || s.url.split('/').pop() || s.url;
    title.title = s.url;
    top.appendChild(title);
    card.appendChild(top);

    const sub = document.createElement('div');
    sub.className = 'muted';
    sub.style.overflow = 'hidden';
    sub.style.textOverflow = 'ellipsis';
    sub.style.whiteSpace = 'nowrap';
    sub.textContent = s._isFiltered
      ? `Filtered: ${s.filterReason}`
      : (s.drm ? `${s.drmReason || 'DRM'} — cannot be downloaded` : s.url);
    card.appendChild(sub);

    if (!s.drm && !s._isFiltered) {
      const actions = document.createElement('div');
      actions.className = 'actions';
      const canDirect = s.streamType === 'progressive' || s.streamType === 'audio' || s.streamType === 'subtitle';
      if (state.companion?.ok) {
        const mkvBtn = document.createElement('button');
        mkvBtn.className = 'btn sm';
        mkvBtn.textContent = 'MKV';
        mkvBtn.onclick = () => quickDownload(s, 'mkv');

        const mp4Btn = document.createElement('button');
        mp4Btn.className = 'btn sm secondary';
        mp4Btn.textContent = 'MP4';
        mp4Btn.onclick = () => quickDownload(s, 'mp4');

        const pickBtn = document.createElement('button');
        pickBtn.className = 'btn sm secondary';
        pickBtn.textContent = 'Select tracks…';
        pickBtn.onclick = () => api?.runtime.sendMessage({ type: 'openManager', tabId: state.tab?.id, streamUrl: s.url });

        actions.append(mkvBtn, mp4Btn, pickBtn);
      } else if (canDirect) {
        const saveBtn = document.createElement('button');
        saveBtn.className = 'btn sm';
        saveBtn.textContent = `Save .${s.extension || 'mp4'} (browser)`;
        saveBtn.onclick = async () => {
          if (!api) return;
          setStatus('Starting direct browser download…');
          const res = await api.runtime.sendMessage({
            type: 'directDownload',
            url: s.url,
            filename: currentState?.suggestedFilename || 'stream',
            extension: s.extension || 'mp4',
            drm: s.drm,
          });
          setStatus(res?.ok ? 'Saved via browser downloads.' : `Error: ${res?.error || 'failed'}`);
        };
        actions.append(saveBtn);
      } else {
        const retryBtn = document.createElement('button');
        retryBtn.className = 'btn sm secondary';
        retryBtn.textContent = 'Start companion';
        retryBtn.onclick = async () => {
          if (!api) return;
          setStatus('Starting companion via Native Messaging…');
          const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: state.tab?.id });
          if (fresh?.ok) {
            render(fresh);
            setStatus(fresh.companion?.ok ? 'Companion connected.' : `Companion offline: ${fresh.companion?.error || 'run streamcatch.py install-host'}`);
          }
        };
        actions.append(retryBtn);
      }
      card.appendChild(actions);
    }

    list.appendChild(card);
  }
}

async function quickDownload(stream, container) {
  if (!api) return;
  let target = stream;
  if (!target.variants?.length && (target.streamType === 'hls' || target.streamType === 'dash')) {
    setStatus('Probing stream tracks…');
    const probed = await api.runtime.sendMessage({
      type: 'probeStream',
      tabId: currentState?.tab?.id,
      url: target.url,
      headers: target.headers || {},
    });
    if (probed?.ok) target = { ...target, ...probed };
    if (target.drm) {
      setStatus(`Refused: ${target.drmReason || 'DRM-protected stream'}`);
      return;
    }
  }
  setStatus(`Starting ${container.toUpperCase()} download…`);
  const domRule = currentState?.effective || {};
  const prefs = {
    ...DEFAULT_PREFERENCES,
    ...(currentState?.settings?.preferences || {}),
    ...(Array.isArray(domRule.preferredResolutions) && domRule.preferredResolutions.length ? { preferredResolutions: domRule.preferredResolutions } : {}),
    ...(Array.isArray(domRule.preferredAudioLanguages) && domRule.preferredAudioLanguages.length ? { preferredAudioLanguages: domRule.preferredAudioLanguages } : {}),
  };
  const best = pickPreferredVariant(target.variants || [], prefs);
  const pickedAudio = pickPreferredTracks(target.audioTracks || [], prefs.preferredAudioLanguages, {
    selectAllMatching: prefs.selectAllPreferredAudio !== false,
  });
  const pickedSubs = pickPreferredTracks(target.subtitleTracks || [], prefs.preferredSubtitleLanguages, {
    selectAllMatching: prefs.selectAllPreferredSubtitles !== false,
  });
  const job = {
    container,
    filename: currentState?.suggestedFilename || 'stream',
    connections: currentState?.settings?.connections || 8,
    headers: target.headers || {},
    video: { url: best?.url || target.url, type: best?.type || target.streamType || 'progressive', initUrl: best?.initUrl, segments: best?.segments, drm: target.drm },
    audio: pickedAudio,
    subtitles: pickedSubs,
  };
  const res = await api.runtime.sendMessage({ type: 'startDownload', job });
  setStatus(res?.ok ? `Queued ${job.filename}.${container}` : `Error: ${res?.error || 'failed'}`);
}

document.getElementById('show-filtered').addEventListener('change', () => currentState && render(currentState));
document.getElementById('open-manager').addEventListener('click', () => {
  api?.runtime.sendMessage({ type: 'openManager', tabId: currentState?.tab?.id, view: 'manager' });
});
document.getElementById('open-filters').addEventListener('click', () => {
  api?.runtime.sendMessage({
    type: 'openManager',
    tabId: currentState?.tab?.id,
    view: 'filters',
    domain: currentState?.host || '',
  });
});
document.getElementById('filter-domain').addEventListener('click', () => {
  api?.runtime.sendMessage({
    type: 'openManager',
    tabId: currentState?.tab?.id,
    view: 'filters',
    domain: currentState?.host || '',
  });
});
document.getElementById('auto-domain').addEventListener('click', async () => {
  if (!api || !currentState?.host) return;
  const next = !currentState.effective?.autoDownload;
  const res = await api.runtime.sendMessage({
    type: 'toggleDomainAutoDownload',
    domain: currentState.host,
    enabled: next,
  });
  if (res?.ok) {
    setStatus(next ? `Auto-download enabled for ${res.key}` : `Auto-download disabled for ${res.key}`);
    const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState.tab?.id });
    if (fresh?.ok) render(fresh);
  }
});
document.getElementById('probe-page').addEventListener('click', async () => {
  if (!api || !currentState?.tab?.url) return;
  setStatus('Probing page via companion…');
  const res = await api.runtime.sendMessage({
    type: 'probeStream',
    tabId: currentState.tab.id,
    url: currentState.tab.url,
    useExtractor: true,
  });
  if (res?.ok) {
    setStatus(res.drm ? `DRM detected (${res.drmReason})` : `Found ${res.variants?.length || 0} variants`);
    const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState.tab.id });
    if (fresh?.ok) render(fresh);
  } else {
    setStatus(res?.reason || res?.error || 'Probe failed');
  }
});
document.getElementById('port').addEventListener('change', async (e) => {
  const port = parseInt(e.target.value, 10);
  if (!api || !port) return;
  await api.runtime.sendMessage({ type: 'saveSettings', settings: { port } });
  const fresh = await api.runtime.sendMessage({ type: 'getTabState' });
  if (fresh?.ok) render(fresh);
});

if (api) {
  api.runtime.sendMessage({ type: 'getTabState' }).then((res) => {
    if (res?.ok) {
      render(res);
      if (res.companion?.ok) {
        api.runtime.sendMessage({ type: 'getJobs' }).then((jr) => jr?.ok && renderMiniQueue(jr.jobs)).catch(() => {});
      }
    }
  });
} else {
  render(DEMO_STATE);
}
