// Toolbar popup controller (live extension mode + deterministic demo mode for screenshots).
import { DEFAULT_PREFERENCES, pickPreferredVariant, pickPreferredTracks } from '../domain/preferences.js';
import { deriveSimilarDomainRule } from '../domain/filters.js';
import { normalizeSegmentBars } from '../domain/progress.js';
import {
  evaluateCompanionStatus,
  detectShellProfile,
  buildCompanionCommands,
  buildComponentInstallCommands,
  formatConcurrencyBadge,
  resolveHosterFavicon,
} from '../domain/protocol.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_STATE = {
  tab: { id: 1, url: 'https://video.example.org/watch/alpine-winter', title: 'Alpine Winter Documentary - ExampleTV' },
  host: 'video.example.org',
  suggestedFilename: 'Alpine Winter Documentary',
  effective: { matchedPattern: '*.example.org', minSizeBytes: 524288, minDurationSeconds: 15, minHeight: 240, autoDownload: true },
  companion: { ok: true, version: '0.1.0', protocolVersion: 7, ffmpeg: true, ytdlp: true, activeJobs: 2 },
  demoJobs: [
    {
      id: 'j1',
      filename: 'Alpine Winter Documentary',
      container: 'mkv',
      state: 'downloading',
      bytesDownloaded: 312_000_000,
      totalBytes: 480_000_000,
      segmentsDone: 142,
      segmentsTotal: 220,
      speedBps: 18_400_000,
      host: 'cdn1.example.org',
      hosterHost: 'streamhub.example.org',
      mediaInfo: { width: 1920, height: 1080, vcodec: 'hevc', acodec: 'eac3', channels: '5.1', bitrateKbps: 4800 },
      segmentStates: [
        { start: 0.0, span: 0.25, done: 1.0, state: 'done' },
        { start: 0.25, span: 0.25, done: 0.72, state: 'active' },
        { start: 0.5, span: 0.25, done: 0.45, state: 'active' },
        { start: 0.75, span: 0.25, done: 0.0, state: 'pending' },
      ],
    },
    {
      id: 'j2',
      filename: 'Northern Lights - S02E03',
      container: 'mkv',
      state: 'paused',
      bytesDownloaded: 128_000_000,
      totalBytes: 310_000_000,
      segmentsDone: 58,
      segmentsTotal: 140,
      speedBps: 0,
      host: 'edge4.archive.example.net',
      hosterHost: 'archive.example.net',
      segmentStates: [
        { start: 0.0, span: 0.25, done: 1.0, state: 'done' },
        { start: 0.25, span: 0.25, done: 0.65, state: 'paused' },
        { start: 0.5, span: 0.25, done: 0.0, state: 'pending' },
        { start: 0.75, span: 0.25, done: 0.0, state: 'pending' },
      ],
    },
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
let companionHelpOpen = null; // null = auto (open on offline/outdated), true/false = manual toggle
let companionShellChoice = null;
let companionActionChoice = null;

function renderCompanionStatus(state) {
  const health = evaluateCompanionStatus(state?.companion);
  const missingFfmpeg = Boolean(state?.companion?.ok && !state?.companion?.ffmpeg);
  const missingYtdlp = Boolean(state?.companion?.ok && !state?.companion?.ytdlp);
  const dot = document.getElementById('dot');
  const label = document.getElementById('companion-label');
  dot.className = health.state === 'ok'
    ? (missingFfmpeg ? 'dot warn' : 'dot on')
    : (health.state === 'outdated' ? 'dot warn' : 'dot off');
  const extraHint = missingYtdlp && !missingFfmpeg ? ' · +yt-dlp' : '';
  label.textContent = `${health.label}${extraHint}`;
  label.title = `${health.hint}${missingYtdlp ? ' Optional yt-dlp is not installed.' : ''} (Click to toggle shell & install commands)`;

  const box = document.getElementById('companion-help');
  if (!box) return;
  const shouldShow = companionHelpOpen !== null ? companionHelpOpen : (health.state !== 'ok' || missingFfmpeg);
  if (!shouldShow) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.className = `companion-help${health.state === 'ok' && !missingFfmpeg ? ' ok' : ''}`;

  const defaultShell = detectShellProfile(state?.companion?.platform || navigator.userAgent || '');
  const shell = companionShellChoice || defaultShell;
  const defaultAction = health.state === 'offline'
    ? 'start'
    : (health.state === 'outdated' ? 'restart' : (missingFfmpeg ? 'install-ffmpeg' : (missingYtdlp ? 'install-ytdlp' : 'restart')));
  const action = companionActionChoice || defaultAction;
  const port = state?.settings?.port || 8770;
  const scriptPath = state?.companion?.scriptPath || '';
  const platform = state?.companion?.platform || navigator.userAgent || 'linux';

  const built = action === 'install-ffmpeg'
    ? buildComponentInstallCommands({ component: 'ffmpeg', shell, platform })
    : (action === 'install-ytdlp'
      ? buildComponentInstallCommands({ component: 'yt-dlp', shell, platform })
      : buildCompanionCommands({ action, shell, port, scriptPath }));

  box.innerHTML = '';
  const top = document.createElement('div');
  top.className = 'ch-top';
  const msg = document.createElement('span');
  msg.className = 'ch-msg';
  msg.textContent = action === 'install-ffmpeg'
    ? 'FFmpeg is required for MKV/MP4/AVI muxing and thumbnail generation.'
    : (action === 'install-ytdlp'
      ? 'yt-dlp is optional and enables probing adaptive sites like YouTube.'
      : health.hint);

  const actSel = document.createElement('select');
  actSel.title = 'Command';
  const actionChoices = [
    ['start', 'Start companion'],
    ['restart', 'Restart companion'],
    ['install-ffmpeg', missingFfmpeg ? 'Install FFmpeg (missing)' : 'Install FFmpeg'],
    ['install-ytdlp', missingYtdlp ? 'Install yt-dlp (missing)' : 'Install yt-dlp'],
  ];
  for (const [val, txt] of actionChoices) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = txt;
    if (val === action) o.selected = true;
    actSel.appendChild(o);
  }
  actSel.onchange = () => {
    companionActionChoice = actSel.value;
    renderCompanionStatus(currentState);
  };

  const shSel = document.createElement('select');
  shSel.title = 'Shell';
  for (const [val, txt] of [['sh', 'sh (Linux/macOS)'], ['pwsh', 'pwsh (PowerShell)'], ['cmd', 'cmd (Windows)']]) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = txt;
    if (val === shell) o.selected = true;
    shSel.appendChild(o);
  }
  shSel.onchange = () => {
    companionShellChoice = shSel.value;
    renderCompanionStatus(currentState);
  };

  top.append(msg, actSel, shSel);

  const guide = document.createElement('div');
  guide.className = 'ch-guide';
  guide.textContent = built.instruction;

  const row = document.createElement('div');
  row.className = 'ch-cmd-row';
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.readOnly = true;
  inp.className = 'ch-cmd';
  inp.value = built.command;
  inp.onclick = () => inp.select();

  const CLIPBOARD_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

  const copyWrap = document.createElement('span');
  copyWrap.className = 'copy-wrap';
  const toast = document.createElement('span');
  toast.className = 'copy-toast';
  toast.setAttribute('role', 'status');
  toast.textContent = `Copied! Paste & run in ${shell}`;

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn icon-btn';
  copyBtn.innerHTML = CLIPBOARD_SVG;
  copyBtn.title = 'Copy command to clipboard';
  copyBtn.setAttribute('aria-label', 'Copy command to clipboard');
  let toastTimer = null;
  copyBtn.onclick = () => {
    const showCopied = () => {
      copyBtn.classList.add('copied');
      copyBtn.innerHTML = CHECK_SVG;
      toast.classList.add('show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        copyBtn.classList.remove('copied');
        copyBtn.innerHTML = CLIPBOARD_SVG;
        toast.classList.remove('show');
      }, 2200);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(built.command).then(showCopied).catch(() => {
        inp.select();
        document.execCommand?.('copy');
        showCopied();
      });
    } else {
      inp.select();
      document.execCommand?.('copy');
      showCopied();
    }
  };
  copyWrap.append(copyBtn, toast);
  row.append(inp, copyWrap);
  box.append(top, guide, row);
}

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

function fmtRate(bps) {
  if (!bps) return '0 B/s';
  if (bps >= 1048576) return `${(bps / 1048576).toFixed(1)} MiB/s`;
  return `${Math.round(bps / 1024)} KiB/s`;
}

function renderPopupDownloads(jobs) {
  const el = document.getElementById('popup-downloads');
  const hdrCnt = document.getElementById('hdr-dl-count');
  const list = Array.isArray(jobs) ? jobs : [];
  const active = list.filter((j) => ['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing'].includes(j.state));
  if (hdrCnt) hdrCnt.textContent = String(active.length > 0 ? active.length : list.length);
  if (!el) return;

  const shown = active.length > 0 ? active.slice(0, 3) : list.slice(0, 2);
  if (shown.length === 0) {
    el.innerHTML = '';
    return;
  }

  el.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'popup-dl-head';
  head.innerHTML = `<span>${active.length > 0 ? `Downloading (${active.length})` : 'Recent Downloads'}</span><span class="spacer"></span>`;
  const finished = list.filter((j) => j.state === 'done' || j.state === 'failed' || j.state === 'cancelled');
  if (finished.length > 0) {
    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn sm secondary';
    clearBtn.textContent = 'Clear';
    clearBtn.title = 'Clear finished, failed and cancelled downloads';
    clearBtn.onclick = async () => {
      if (!api) return;
      for (const fj of finished) {
        await api.runtime.sendMessage({ type: 'deleteJob', jobId: fj.id });
      }
      pollPopupJobs();
    };
    head.appendChild(clearBtn);
  }
  const openBtn = document.createElement('button');
  openBtn.className = 'btn sm secondary';
  openBtn.textContent = 'Full queue →';
  openBtn.onclick = () => api?.runtime.sendMessage({ type: 'openManager', tabId: currentState?.tab?.id, view: 'downloads' });
  head.appendChild(openBtn);
  el.appendChild(head);

  for (const j of shown) {
    const card = document.createElement('div');
    card.className = 'popup-dl-card';
    const pct = j.state === 'done'
      ? 100
      : (j.totalBytes > 0 ? Math.min(100, Math.round((j.bytesDownloaded / j.totalBytes) * 100))
        : (j.segmentsTotal > 0 ? Math.min(100, Math.round((j.segmentsDone / j.segmentsTotal) * 100)) : 0));

    const top = document.createElement('div');
    top.className = 'top';
    const fav = resolveHosterFavicon(j);
    const makeFavFallback = () => {
      const sp = document.createElement('span');
      sp.className = 'job-favicon-fallback';
      sp.textContent = fav.monogram;
      sp.title = fav.tooltip;
      return sp;
    };
    let favEl;
    if (fav.primaryUrl) {
      const img = document.createElement('img');
      img.className = 'job-favicon';
      img.width = 16;
      img.height = 16;
      img.alt = fav.host || '';
      img.title = fav.tooltip;
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      let triedFb = false;
      img.onerror = () => {
        if (!triedFb && fav.fallbackUrl) {
          triedFb = true;
          img.src = fav.fallbackUrl;
          return;
        }
        img.replaceWith(makeFavFallback());
      };
      img.src = fav.primaryUrl;
      favEl = img;
    } else {
      favEl = makeFavFallback();
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${j.filename}.${j.container || 'mkv'}`;
    const b = document.createElement('span');
    b.className = `badge ${j.state === 'done' ? 'mp4' : j.state === 'failed' ? 'drm' : j.state === 'recording' ? 'live' : j.state === 'paused' ? 'paused' : ''}`;
    b.textContent = j.state === 'recording' ? 'LIVE' : (j.state === 'paused' ? 'PAUSED' : j.state);
    top.append(favEl, name, b);

    if (j.autoAdjusted && ['queued', 'downloading', 'recording'].includes(j.state)) {
      const cb = formatConcurrencyBadge({
        requested: j.requestedConnections,
        effective: j.effectiveConnections,
        autoAdjusted: j.autoAdjusted,
        reason: j.adjustReason,
      });
      const pill = document.createElement('span');
      pill.className = 'conn-badge conn-auto-derived';
      pill.textContent = cb.text;
      pill.title = cb.tooltip;
      top.appendChild(pill);
    }

    if (j.state === 'recording') {
      const stopBtn = document.createElement('button');
      stopBtn.className = 'btn sm';
      stopBtn.textContent = 'Stop';
      stopBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'stopJob', jobId: j.id });
        pollPopupJobs();
      };
      top.appendChild(stopBtn);
    }
    if (j.state === 'queued' || j.state === 'probing' || j.state === 'downloading') {
      const pauseBtn = document.createElement('button');
      pauseBtn.className = 'btn sm secondary';
      pauseBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="1.5" width="3" height="9" rx="0.8"/><rect x="7" y="1.5" width="3" height="9" rx="0.8"/></svg>';
      pauseBtn.title = 'Pause download';
      pauseBtn.setAttribute('aria-label', 'Pause download');
      pauseBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'pauseJob', jobId: j.id });
        pollPopupJobs();
      };
      top.appendChild(pauseBtn);
    } else if (j.state === 'paused') {
      const resumeBtn = document.createElement('button');
      resumeBtn.className = 'btn sm';
      resumeBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><polygon points="2.5,1.5 10.5,6 2.5,10.5"/></svg>';
      resumeBtn.title = 'Resume download';
      resumeBtn.setAttribute('aria-label', 'Resume download');
      resumeBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'resumeJob', jobId: j.id });
        pollPopupJobs();
      };
      top.appendChild(resumeBtn);
    }
    if (j.state === 'queued' || j.state === 'probing' || j.state === 'downloading' || j.state === 'paused' || j.state === 'recording') {
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn sm danger';
      cancelBtn.textContent = '×';
      cancelBtn.title = 'Abort download';
      cancelBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
        const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState?.tab?.id });
        if (fresh?.ok) render(fresh);
        pollPopupJobs();
      };
      top.appendChild(cancelBtn);
    } else {
      const remBtn = document.createElement('button');
      remBtn.className = 'btn sm secondary';
      remBtn.textContent = '×';
      remBtn.title = 'Remove from list';
      remBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'deleteJob', jobId: j.id });
        pollPopupJobs();
      };
      top.appendChild(remBtn);
    }
    card.appendChild(top);

    const bar = document.createElement('div');
    bar.className = 'progress-bar segmented';
    for (const sb of normalizeSegmentBars(j.segmentStates, pct, j.state)) {
      const slot = document.createElement('div');
      slot.className = 'seg-slot';
      slot.style.left = `${sb.leftPct}%`;
      slot.style.width = `${sb.widthPct}%`;
      const fill = document.createElement('span');
      fill.className = `seg-fill ${sb.state}`;
      fill.style.width = `${sb.fillPct}%`;
      slot.appendChild(fill);
      bar.appendChild(slot);
    }
    card.appendChild(bar);

    const meta = document.createElement('div');
    meta.className = 'muted';
    const mi = j.mediaInfo;
    const miText = mi
      ? [
          mi.height ? `${mi.height}p` : '',
          mi.vcodec ? mi.vcodec.toUpperCase() : '',
          mi.acodec ? `${mi.acodec.toUpperCase()}${mi.channels ? ` ${mi.channels}` : ''}` : '',
          mi.bitrateKbps ? `${(mi.bitrateKbps / 1000).toFixed(1)} Mbps` : '',
        ].filter(Boolean).join(' · ')
      : '';
    meta.textContent = j.state === 'done'
      ? `Done · ${fmtSize(j.bytesDownloaded)}${miText ? ` · ${miText}` : ''}`
      : j.state === 'failed'
        ? `Failed: ${j.error || 'error'}`
        : `${pct}% · ${j.segmentsDone || 0}/${j.segmentsTotal || '?'} segs · ${fmtSize(j.bytesDownloaded)} · ${fmtRate(j.speedBps)}${miText ? ` · ${miText}` : ''}`;
    card.appendChild(meta);
    el.appendChild(card);
  }
}

function pollPopupJobs() {
  if (!api) return;
  api.runtime.sendMessage({ type: 'getJobs' }).then((jr) => {
    if (jr?.ok) renderPopupDownloads(jr.jobs);
  }).catch(() => {});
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
  if (state.autoEvent?.text && !document.getElementById('status').textContent) {
    setStatus(state.autoEvent.text);
  }
  if (state.demoJobs) renderPopupDownloads(state.demoJobs);

  renderCompanionStatus(state);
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
    const mi = s.mediaInfo;
    const parts = [];
    if (best?.height) parts.push(`${best.height}p`);
    else if (mi?.height) parts.push(`${mi.height}p`);
    if (mi?.vcodec) parts.push(mi.vcodec.toUpperCase());
    if (mi?.acodec) parts.push(`${mi.acodec.toUpperCase()}${mi.channels ? ` ${mi.channels}` : ''}`);
    if (mi?.bitrateKbps) parts.push(`${(mi.bitrateKbps / 1000).toFixed(1)} Mbps`);
    if (s.durationSeconds) parts.push(fmtDuration(s.durationSeconds));
    else if (mi?.durationSeconds) parts.push(fmtDuration(mi.durationSeconds));
    if (s.sizeBytes) parts.push(fmtSize(s.sizeBytes));
    if (s.audioTracks?.length) parts.push(`${s.audioTracks.length} audio`);
    if (s.subtitleTracks?.length) parts.push(`${s.subtitleTracks.length} subs`);
    if (s.probingInternals) {
      const pb = document.createElement('span');
      pb.className = 'badge muted';
      pb.textContent = 'probing…';
      top.appendChild(pb);
    }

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
            tabId: currentState?.tab?.id,
            url: s.url,
            filename: currentState?.suggestedFilename || 'stream',
            extension: s.extension || 'mp4',
            drm: s.drm,
          });
          setStatus(res?.ok ? 'Saved via browser downloads.' : `Error: ${res?.error || 'failed'}`);
          if (res?.ok) {
            const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState?.tab?.id });
            if (fresh?.ok) render(fresh);
          }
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
  const s = currentState?.settings || {};
  const fname = currentState?.suggestedFilename || 'stream';
  const job = {
    sourceUrl: target.url,
    container,
    filename: fname,
    connections: s.connections ?? 'auto',
    headers: target.headers || {},
    video: { url: best?.url || target.url, type: best?.type || target.streamType || 'progressive', initUrl: best?.initUrl, segments: best?.segments, drm: target.drm },
    audio: pickedAudio,
    subtitles: pickedSubs,
    metadata: {
      stripExisting: s.stripMetadata !== false,
      title: fname,
      videoTitle: s.defaultVideoTitle ?? '',
      sourceUrl: currentState?.tab?.url || target.url,
      embedSourceUrl: s.embedSourceUrl !== false,
      comment: s.defaultMetadataComment || '',
    },
    ...(s.defaultThumbnailMode && s.defaultThumbnailMode !== 'none'
      ? {
          thumbnail: {
            mode: s.defaultThumbnailMode,
            url: currentState?.pageMeta?.thumbnailUrl || '',
            fallbackGenerate: true,
            timestampSeconds: 5,
            embed: true,
            saveSidecar: Boolean(s.defaultThumbnailSaveSidecar),
          },
        }
      : {}),
  };
  const res = await api.runtime.sendMessage({ type: 'startDownload', tabId: currentState?.tab?.id, job });
  setStatus(
    res?.ok
      ? (res.deduplicated ? `Already in queue: ${job.filename}.${container}` : `Queued ${job.filename}.${container}`)
      : `Error: ${res?.error || 'failed'}`,
  );
  if (res?.ok) {
    const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState?.tab?.id });
    if (fresh?.ok) render(fresh);
    pollPopupJobs();
  }
}

document.getElementById('companion-label')?.addEventListener('click', () => {
  const health = evaluateCompanionStatus(currentState?.companion);
  const currentlyOpen = companionHelpOpen !== null ? companionHelpOpen : (health.state !== 'ok');
  companionHelpOpen = !currentlyOpen;
  if (currentState) renderCompanionStatus(currentState);
});
document.getElementById('show-filtered').addEventListener('change', () => currentState && render(currentState));
document.getElementById('open-downloads').addEventListener('click', () => {
  api?.runtime.sendMessage({ type: 'openManager', tabId: currentState?.tab?.id, view: 'downloads' });
});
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
    tabId: currentState.tab?.id,
    enabled: next,
  });
  if (res?.ok) {
    setStatus(next ? `Auto-download enabled for ${res.key} — checking detected streams…` : `Auto-download disabled for ${res.key}`);
    const fresh = await api.runtime.sendMessage({ type: 'getTabState', tabId: currentState.tab?.id });
    if (fresh?.ok) render(fresh);
    setTimeout(pollPopupJobs, 800);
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
      if (res.companion?.ok) pollPopupJobs();
    }
  });
  setInterval(pollPopupJobs, 1000);
} else {
  render(DEMO_STATE);
}
