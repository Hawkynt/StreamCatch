// Full track picker and concurrent download queue manager (live + demo mode).
import { LANGUAGES, normalizeIso639, formatLanguageOption } from '../domain/languages.js';
import { normalizeSegmentBars } from '../domain/progress.js';
import { DEFAULT_PREFERENCES, pickPreferredVariant, pickPreferredTracks } from '../domain/preferences.js';
import {
  evaluateCompanionStatus,
  detectShellProfile,
  buildCompanionCommands,
  buildComponentInstallCommands,
  formatConcurrencyBadge,
} from '../domain/protocol.js';
import { BUILTIN_TEMPLATE_PRESETS, resolvePresetById, applyMediaPreset } from '../domain/templates.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_DATA = {
  suggestedFilename: 'Alpine Winter Documentary',
  companion: { ok: true, version: '0.1.0', protocolVersion: 5, ffmpeg: true, ytdlp: true },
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
      { id: 'a_und', language: '', name: 'Track 3 (no language tag)', channels: '2', codec: 'mp4a.40.2', default: false, url: 'https://cdn2.example.org/alpine/audio-3.m3u8' },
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
      segmentStates: [
        { start: 0.0, span: 0.125, done: 1.0, state: 'done' },
        { start: 0.125, span: 0.125, done: 1.0, state: 'done' },
        { start: 0.25, span: 0.125, done: 0.85, state: 'active' },
        { start: 0.375, span: 0.125, done: 0.62, state: 'active' },
        { start: 0.5, span: 0.125, done: 1.0, state: 'done' },
        { start: 0.625, span: 0.125, done: 0.48, state: 'active' },
        { start: 0.75, span: 0.125, done: 0.30, state: 'active' },
        { start: 0.875, span: 0.125, done: 0.0, state: 'pending' },
      ],
      speedBps: 18_400_000,
      etaSeconds: 9,
      host: 'cdn1.example.org',
      mediaInfo: { width: 1920, height: 1080, vcodec: 'hevc', acodec: 'eac3', channels: '5.1', bitrateKbps: 4800 },
      requestedConnections: 100,
      effectiveConnections: 4,
      autoAdjusted: true,
      adjustReason: 'Bandwidth saturated at 4 concurrent segments (18.4 MiB/s plateau) (requested 100)',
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
let userPreferences = DEFAULT_PREFERENCES;
let allOpenTabs = [];
let lastJobs = [];
const selectedJobIds = new Set();
let lastCompanionState = null;
let lastCompanionPort = 8770;
let managerHelpOpen = null;
let managerShellChoice = null;
let managerActionChoice = null;
let loadedSettings = {};
let lastTabState = null;
let lastLookupMeta = null;

function formatMediaPillText(mi) {
  if (!mi || typeof mi !== 'object') return '';
  return [
    mi.height ? `${mi.height}p` : '',
    mi.vcodec ? mi.vcodec.toUpperCase() : '',
    mi.acodec ? `${mi.acodec.toUpperCase()}${mi.channels ? ` ${mi.channels}` : ''}` : '',
    mi.bitrateKbps ? `${(mi.bitrateKbps / 1000).toFixed(1)} Mbps` : '',
  ].filter(Boolean).join(' · ');
}

function populatePresetDropdown(userPresets = [], selectedId = '') {
  const sel = document.getElementById('preset-select');
  if (!sel) return;
  sel.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'Manual / Custom filename';
  sel.appendChild(noneOpt);
  for (const p of [...BUILTIN_TEMPLATE_PRESETS, ...(userPresets || [])]) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.builtin ? `${p.name} (built-in)` : `${p.name} (user)`;
    if (p.id === selectedId) o.selected = true;
    sel.appendChild(o);
  }
}

function applyPresetToTrackPicker(presetId, metaOverride = null) {
  if (!presetId) return;
  const preset = resolvePresetById(presetId, loadedSettings.userPresets || []);
  const container = document.getElementById('container').value || 'mkv';
  const curName = document.getElementById('filename').value.trim() || lastTabState?.suggestedFilename || 'stream';
  const meta = metaOverride || lastLookupMeta || { name: curName, showname: curName, title: curName };
  const audioInputs = [...document.querySelectorAll('input[data-audio-title-idx]')];
  const subInputs = [...document.querySelectorAll('input[data-sub-title-idx]')];
  const applied = applyMediaPreset(preset, {
    ...meta,
    domain: lastTabState?.host || '',
    container,
    mediaInfo: activeStream?.mediaInfo || null,
  }, { audioCount: audioInputs.length || 1, subtitleCount: subInputs.length });

  if (applied.filename) document.getElementById('filename').value = applied.filename;
  document.getElementById('meta-title').value = applied.containerTitle || '';
  document.getElementById('meta-video-title').value = applied.videoTitle || '';
  if (applied.videoLanguage) {
    const vIdx = document.querySelector('input[name="video"]:checked')?.value || '0';
    const vSel = document.querySelector(`select[data-video-lang-idx="${vIdx}"]`);
    if (vSel) { vSel.value = applied.videoLanguage; vSel.classList.remove('missing'); }
  }
  if (audioInputs.length > 0) {
    audioInputs.forEach((inp, i) => {
      const rule = applied.audioTracks[i];
      if (!rule) return;
      if (rule.title) inp.value = rule.title;
      const sel = document.querySelector(`select[data-audio-lang-idx="${i}"]`);
      if (sel && rule.language) { sel.value = rule.language; sel.classList.remove('missing'); }
    });
  } else if (applied.audioTracks[0]) {
    const muxTitle = document.querySelector('input[data-muxed-audio-title]');
    const muxLang = document.querySelector('select[data-muxed-audio-lang]');
    if (muxTitle && applied.audioTracks[0].title) muxTitle.value = applied.audioTracks[0].title;
    if (muxLang && applied.audioTracks[0].language) { muxLang.value = applied.audioTracks[0].language; muxLang.classList.remove('missing'); }
  }
  subInputs.forEach((inp, i) => {
    const rule = applied.subtitleTracks[i];
    if (!rule) return;
    if (rule.title) inp.value = rule.title;
    const sel = document.querySelector(`select[data-sub-lang-idx="${i}"]`);
    if (sel && rule.language) { sel.value = rule.language; sel.classList.remove('missing'); }
  });
  if (meta?.posterUrl && !document.getElementById('thumb-url').value.trim()) {
    document.getElementById('thumb-url').value = meta.posterUrl;
  }
}

function renderManagerCompanion(companion, port = 8770) {
  lastCompanionState = companion;
  lastCompanionPort = port || 8770;
  const health = evaluateCompanionStatus(companion);
  const missingFfmpeg = Boolean(companion?.ok && !companion?.ffmpeg);
  const missingYtdlp = Boolean(companion?.ok && !companion?.ytdlp);
  const dot = document.getElementById('dot');
  const label = document.getElementById('companion-label');
  dot.className = health.state === 'ok'
    ? (missingFfmpeg ? 'dot warn' : 'dot on')
    : (health.state === 'outdated' ? 'dot warn' : 'dot off');
  const extraHint = missingYtdlp && !missingFfmpeg ? ' · +Install yt-dlp' : '';
  label.textContent = `${health.label}${extraHint}`;
  label.title = `${health.hint}${missingYtdlp ? ' Optional yt-dlp is not installed.' : ''} (Click to toggle shell & install commands)`;

  const box = document.getElementById('companion-help');
  if (!box) return;
  const shouldShow = managerHelpOpen !== null ? managerHelpOpen : (health.state !== 'ok' || missingFfmpeg);
  if (!shouldShow) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.className = `companion-help${health.state === 'ok' && !missingFfmpeg ? ' ok' : ''}`;

  const defaultShell = detectShellProfile(companion?.platform || navigator.userAgent || '');
  const shell = managerShellChoice || defaultShell;
  const defaultAction = health.state === 'offline'
    ? 'start'
    : (health.state === 'outdated' ? 'restart' : (missingFfmpeg ? 'install-ffmpeg' : (missingYtdlp ? 'install-ytdlp' : 'restart')));
  const action = managerActionChoice || defaultAction;
  const platform = companion?.platform || navigator.userAgent || 'linux';
  const built = action === 'install-ffmpeg'
    ? buildComponentInstallCommands({ component: 'ffmpeg', shell, platform })
    : (action === 'install-ytdlp'
      ? buildComponentInstallCommands({ component: 'yt-dlp', shell, platform })
      : buildCompanionCommands({ action, shell, port: lastCompanionPort, scriptPath: companion?.scriptPath || '' }));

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
    managerActionChoice = actSel.value;
    renderManagerCompanion(lastCompanionState, lastCompanionPort);
  };

  const shSel = document.createElement('select');
  for (const [val, txt] of [['sh', 'sh (Linux/macOS)'], ['pwsh', 'pwsh (PowerShell)'], ['cmd', 'cmd (Windows)']]) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = txt;
    if (val === shell) o.selected = true;
    shSel.appendChild(o);
  }
  shSel.onchange = () => {
    managerShellChoice = shSel.value;
    renderManagerCompanion(lastCompanionState, lastCompanionPort);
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

document.getElementById('companion-label')?.addEventListener('click', () => {
  const health = evaluateCompanionStatus(lastCompanionState);
  const currentlyOpen = managerHelpOpen !== null ? managerHelpOpen : (health.state !== 'ok');
  managerHelpOpen = !currentlyOpen;
  renderManagerCompanion(lastCompanionState, lastCompanionPort);
});

function switchPane(paneId) {
  for (const btn of document.querySelectorAll('.tabs button')) {
    const active = btn.dataset.pane === paneId;
    btn.classList.toggle('active', active);
    const pane = document.getElementById(btn.dataset.pane);
    if (pane) pane.classList.toggle('hidden', !active);
  }
}

for (const btn of document.querySelectorAll('.tabs button')) {
  btn.addEventListener('click', () => switchPane(btn.dataset.pane));
}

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

function buildLanguageSelect(initialLang, dataAttr, idx) {
  const normalized = normalizeIso639(initialLang);
  const sel = document.createElement('select');
  sel.className = `lang-select${normalized ? '' : ' missing'}`;
  sel.dataset[dataAttr] = String(idx);
  sel.title = 'Assign 3-letter ISO 639-2 language tag for MKV/MP4 metadata';

  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = formatLanguageOption(null);
  sel.appendChild(blank);

  let matched = false;
  for (const lang of LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = formatLanguageOption(lang);
    if (lang.code === normalized) {
      opt.selected = true;
      matched = true;
    }
    sel.appendChild(opt);
  }
  if (normalized && !matched) {
    const custom = document.createElement('option');
    custom.value = normalized;
    custom.textContent = `🌐 ${normalized.toUpperCase()}`;
    custom.selected = true;
    sel.appendChild(custom);
  }
  sel.addEventListener('change', () => {
    sel.classList.toggle('missing', !sel.value);
  });
  return sel;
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

  const bestVariant = pickPreferredVariant(variants, userPreferences);
  const preferredAudios = new Set(pickPreferredTracks(stream?.audioTracks || [], userPreferences.preferredAudioLanguages, {
    selectAllMatching: userPreferences.selectAllPreferredAudio !== false,
  }));
  const preferredSubs = new Set(pickPreferredTracks(stream?.subtitleTracks || [], userPreferences.preferredSubtitleLanguages, {
    selectAllMatching: userPreferences.selectAllPreferredSubtitles !== false,
  }));

  variants.forEach((v, i) => {
    const row = document.createElement('div');
    row.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'radio';
    inp.name = 'video';
    inp.value = String(i);
    inp.checked = bestVariant ? v === bestVariant : i === 0;
    const text = document.createElement('span');
    text.textContent = v.height ? `${v.width}×${v.height}${v.frameRate ? ` @ ${v.frameRate}fps` : ''}` : 'Direct stream';
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = [v.codecs, v.bandwidth ? `${Math.round(v.bandwidth / 1000)} kbps` : ''].filter(Boolean).join(' · ');
    const langSel = buildLanguageSelect(v.language, 'videoLangIdx', i);
    row.append(inp, text, meta, langSel);
    vBox.appendChild(row);
  });

  (stream?.audioTracks || []).forEach((a, i) => {
    const row = document.createElement('div');
    row.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.audioIdx = String(i);
    inp.checked = preferredAudios.size > 0 ? preferredAudios.has(a) : Boolean(a.default || i === 0);
    const text = document.createElement('span');
    text.textContent = a.name || `Audio ${i + 1}`;
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = [a.channels ? `${a.channels}ch` : '', a.codec].filter(Boolean).join(' · ');
    const titleInp = document.createElement('input');
    titleInp.type = 'text';
    titleInp.className = 'track-title-input';
    titleInp.dataset.audioTitleIdx = String(i);
    titleInp.value = a.title || a.name || '';
    titleInp.placeholder = 'MKV stream name…';
    titleInp.title = 'Audio stream title embedded in MKV/MP4 metadata';
    const langSel = buildLanguageSelect(a.language, 'audioLangIdx', i);
    row.append(inp, text, info, titleInp, langSel);
    aBox.appendChild(row);
  });
  if (!stream?.audioTracks?.length) {
    const row = document.createElement('div');
    row.className = 'track-opt';
    const text = document.createElement('span');
    text.textContent = 'Muxed video audio';
    const titleInp = document.createElement('input');
    titleInp.type = 'text';
    titleInp.className = 'track-title-input';
    titleInp.dataset.muxedAudioTitle = '0';
    titleInp.placeholder = 'MKV stream name…';
    titleInp.title = 'Muxed audio stream title embedded in MKV/MP4 metadata';
    const langSel = buildLanguageSelect('', 'muxedAudioLang', 0);
    row.append(text, titleInp, langSel);
    aBox.appendChild(row);
  }

  (stream?.subtitleTracks || []).forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'track-opt';
    const inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.dataset.subIdx = String(i);
    inp.checked = preferredSubs.size > 0 ? preferredSubs.has(s) : Boolean(s.default || i === 0);
    const text = document.createElement('span');
    text.textContent = s.name || `Subtitle ${i + 1}`;
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = (s.format || 'vtt').toUpperCase();
    const titleInp = document.createElement('input');
    titleInp.type = 'text';
    titleInp.className = 'track-title-input';
    titleInp.dataset.subTitleIdx = String(i);
    titleInp.value = s.title || s.name || '';
    titleInp.placeholder = 'MKV stream name…';
    titleInp.title = 'Subtitle stream title embedded in MKV/MP4 metadata';
    const langSel = buildLanguageSelect(s.language, 'subLangIdx', i);
    row.append(inp, text, info, titleInp, langSel);
    sBox.appendChild(row);
  });
  if (!stream?.subtitleTracks?.length) {
    sBox.innerHTML = '<div class="muted">No subtitle tracks detected</div>';
  }
}

function parseConnInput(raw, fallback = 'auto') {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'auto') return 'auto';
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? Math.max(1, Math.min(128, n)) : fallback;
}

function renderHostLimits(hosts = {}) {
  const box = document.getElementById('host-limits-list');
  if (!box) return;
  if (document.activeElement?.dataset?.liveConnInput?.startsWith('host:')) return;
  const entries = Object.values(hosts || {});
  box.innerHTML = '';
  if (entries.length === 0) return;

  const lbl = document.createElement('span');
  lbl.className = 'muted';
  lbl.textContent = 'Per-hoster limits:';
  box.appendChild(lbl);

  for (const h of entries) {
    const badge = formatConcurrencyBadge({
      requested: h.requested,
      effective: h.effective,
      autoAdjusted: h.autoAdjusted,
      reason: h.reason,
    });
    const chip = document.createElement('span');
    chip.className = `host-chip${badge.isAutoDerived ? ' conn-auto-derived' : ''}`;
    chip.title = badge.tooltip;

    const name = document.createElement('strong');
    name.textContent = h.host;

    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = `conn-input${badge.isAutoDerived ? ' conn-auto-derived' : ''}`;
    inp.value = String(h.effective);
    inp.title = badge.tooltip;
    inp.dataset.liveConnInput = `host:${h.host}`;
    inp.onchange = async () => {
      if (!api) return;
      const val = parseConnInput(inp.value, 'auto');
      const r = await api.runtime.sendMessage({
        type: 'updateCompanionSettings',
        settings: { hostLimits: { [h.host]: val } },
      });
      if (r?.ok) {
        document.getElementById('live-net-status').textContent = `Updated ${h.host} limit to ${val}`;
        if (r.hosts) renderHostLimits(r.hosts);
      }
    };

    const autoB = document.createElement('button');
    autoB.type = 'button';
    autoB.className = 'btn sm secondary';
    autoB.textContent = 'Auto';
    autoB.title = `Reset ${h.host} to automatic detection`;
    autoB.onclick = async () => {
      if (!api) return;
      const r = await api.runtime.sendMessage({
        type: 'updateCompanionSettings',
        settings: { hostLimits: { [h.host]: 'auto' } },
      });
      if (r?.ok && r.hosts) renderHostLimits(r.hosts);
    };

    chip.append(name, inp, autoB);
    if (badge.isAutoDerived) {
      const bolt = document.createElement('span');
      bolt.className = 'conn-badge conn-auto-derived';
      bolt.textContent = '⚡';
      bolt.title = badge.tooltip;
      chip.appendChild(bolt);
    }
    box.appendChild(chip);
  }
}

function renderJobsInto(box, jobs, withCheckboxes = false) {
  if (!box) return;
  if (withCheckboxes && document.activeElement?.dataset?.liveConnInput?.startsWith('job:')) return;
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
    const isActive = ['queued', 'probing', 'downloading', 'recording', 'muxing'].includes(j.state);

    const top = document.createElement('div');
    top.className = 'top';
    if (withCheckboxes) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.jobSelectId = j.id;
      cb.checked = selectedJobIds.has(j.id);
      cb.onchange = () => {
        if (cb.checked) selectedJobIds.add(j.id);
        else selectedJobIds.delete(j.id);
      };
      top.appendChild(cb);
    }
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${j.filename}.${j.container}`;
    const badge = document.createElement('span');
    badge.className = `badge ${j.state === 'done' ? 'mp4' : j.state === 'failed' ? 'drm' : j.state === 'recording' ? 'live' : ''}`;
    badge.textContent = j.state === 'recording' ? 'LIVE REC' : j.state;
    top.append(name, badge);

    const miText = formatMediaPillText(j.mediaInfo);
    if (miText) {
      const mp = document.createElement('span');
      mp.className = 'media-pill';
      mp.textContent = miText;
      mp.title = 'Live media telemetry probed from first downloaded block via ffprobe';
      top.appendChild(mp);
    }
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
    if (isActive) {
      const cBadge = formatConcurrencyBadge({
        requested: j.requestedConnections ?? 'auto',
        effective: j.effectiveConnections ?? 8,
        autoAdjusted: j.autoAdjusted,
        reason: j.adjustReason,
      });
      if (withCheckboxes) {
        const ctrl = document.createElement('span');
        ctrl.className = 'conn-ctrl';
        const cLbl = document.createElement('span');
        cLbl.className = 'muted';
        cLbl.textContent = cBadge.isAutoDerived ? '⚡ Segs:' : 'Segs:';
        cLbl.title = cBadge.tooltip;
        const cInp = document.createElement('input');
        cInp.type = 'text';
        cInp.className = `conn-input${cBadge.isAutoDerived ? ' conn-auto-derived' : ''}`;
        cInp.value = String(j.effectiveConnections ?? j.requestedConnections ?? 'auto');
        cInp.title = cBadge.tooltip;
        cInp.dataset.liveConnInput = `job:${j.id}`;
        cInp.onchange = async () => {
          if (!api) return;
          const val = parseConnInput(cInp.value, 'auto');
          await api.runtime.sendMessage({ type: 'setJobConnections', jobId: j.id, connections: val });
          const r = await api.runtime.sendMessage({ type: 'getJobs' });
          if (r?.ok) renderJobs(r.jobs, r.hosts);
        };
        const autoBtn = document.createElement('button');
        autoBtn.type = 'button';
        autoBtn.className = 'btn sm secondary';
        autoBtn.textContent = 'Auto';
        autoBtn.title = 'Switch this file to automatic segment concurrency';
        autoBtn.onclick = async () => {
          if (!api) return;
          await api.runtime.sendMessage({ type: 'setJobConnections', jobId: j.id, connections: 'auto' });
          const r = await api.runtime.sendMessage({ type: 'getJobs' });
          if (r?.ok) renderJobs(r.jobs, r.hosts);
        };
        ctrl.append(cLbl, cInp, autoBtn);
        top.appendChild(ctrl);
      } else if (cBadge.isAutoDerived) {
        const pill = document.createElement('span');
        pill.className = 'conn-badge conn-auto-derived';
        pill.textContent = cBadge.text;
        pill.title = cBadge.tooltip;
        top.appendChild(pill);
      }
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn sm danger';
      cancelBtn.textContent = 'Abort';
      cancelBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs);
      };
      top.appendChild(cancelBtn);
    } else {
      const remBtn = document.createElement('button');
      remBtn.className = 'btn sm secondary';
      remBtn.textContent = 'Remove';
      remBtn.onclick = async () => {
        if (!api) return;
        selectedJobIds.delete(j.id);
        await api.runtime.sendMessage({ type: 'deleteJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs);
      };
      top.appendChild(remBtn);
    }
    row.appendChild(top);

    const bar = document.createElement('div');
    bar.className = 'progress-bar segmented';
    const segBars = normalizeSegmentBars(j.segmentStates, pct, j.state);
    for (const sb of segBars) {
      const slot = document.createElement('div');
      slot.className = 'seg-slot';
      slot.style.left = `${sb.leftPct}%`;
      slot.style.width = `${sb.widthPct}%`;
      slot.title = `Part ${sb.index + 1}: ${Math.round(sb.fillPct)}% (${sb.state})`;
      const fill = document.createElement('span');
      fill.className = `seg-fill ${sb.state}`;
      fill.style.width = `${sb.fillPct}%`;
      slot.appendChild(fill);
      bar.appendChild(slot);
    }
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
    if (j.autoAdjusted && j.adjustReason) {
      const why = document.createElement('div');
      why.className = 'conn-reason';
      why.textContent = `⚡ ${j.adjustReason}`;
      row.appendChild(why);
    }
    box.appendChild(row);
  }
}

function renderJobs(jobs, hosts = null) {
  lastJobs = jobs || [];
  const validIds = new Set(lastJobs.map((j) => j.id));
  for (const id of [...selectedJobIds]) {
    if (!validIds.has(id)) selectedJobIds.delete(id);
  }
  const cnt = document.getElementById('jobs-count');
  if (cnt) cnt.textContent = String(lastJobs.length);
  renderJobsInto(document.getElementById('jobs'), lastJobs, false);
  renderJobsInto(document.getElementById('jobs-full'), lastJobs, true);
  if (hosts) renderHostLimits(hosts);
}

function renderAllTabs(tabs) {
  allOpenTabs = tabs || [];
  const cnt = document.getElementById('all-tabs-count');
  if (cnt) cnt.textContent = String(allOpenTabs.length);
  const box = document.getElementById('all-tabs-list');
  if (!box) return;
  box.innerHTML = '';
  if (allOpenTabs.length === 0) {
    box.innerHTML = '<div class="muted">No other open tabs have detected streams yet. Open video tabs and click Refresh.</div>';
    return;
  }
  allOpenTabs.forEach((t, idx) => {
    const downloadable = (t.accepted || []).filter((s) => !s.drm);
    const primary = downloadable[0];
    const row = document.createElement('div');
    row.className = 'tab-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.tabBatchIdx = String(idx);
    cb.checked = Boolean(primary && !primary.autoQueued);
    cb.disabled = !primary;
    const grow = document.createElement('div');
    grow.className = 'grow';
    const title = document.createElement('div');
    title.className = 't-title';
    title.textContent = t.suggestedFilename || t.title;
    const sub = document.createElement('div');
    sub.className = 't-sub';
    sub.textContent = `${t.host} · ${downloadable.length} stream(s)${primary ? ` · ${(primary.streamType || '').toUpperCase()}` : ' · DRM only'}`;
    grow.append(title, sub);
    const badge = document.createElement('span');
    badge.className = `badge ${primary?.autoQueued ? 'mp4' : (!primary ? 'drm' : '')}`;
    badge.textContent = primary?.autoQueued ? 'AUTO-QUEUED' : (primary ? (primary.streamType || 'READY').toUpperCase() : 'DRM');
    row.append(cb, grow, badge);
    box.appendChild(row);
  });
}

async function initLive() {
  const qs = new URLSearchParams(location.search);
  const tabId = qs.get('tabId') ? parseInt(qs.get('tabId'), 10) : undefined;
  const streamUrl = qs.get('stream');
  const view = qs.get('view');
  if (view === 'downloads') switchPane('pane-downloads');
  else if (view === 'tabs') switchPane('pane-all-tabs');

  const state = await api.runtime.sendMessage({ type: 'getTabState', tabId });
  lastTabState = state;
  loadedSettings = state?.settings || {};
  const domRule = state?.effective || {};
  populatePresetDropdown(loadedSettings.userPresets || [], domRule.templatePresetId || loadedSettings.defaultPresetId || '');
  userPreferences = {
    ...DEFAULT_PREFERENCES,
    ...(state?.settings?.preferences || {}),
    ...(Array.isArray(domRule.preferredResolutions) && domRule.preferredResolutions.length ? { preferredResolutions: domRule.preferredResolutions } : {}),
    ...(Array.isArray(domRule.preferredAudioLanguages) && domRule.preferredAudioLanguages.length ? { preferredAudioLanguages: domRule.preferredAudioLanguages } : {}),
  };
  const s = state?.settings || {};
  document.getElementById('filename').value = state?.suggestedFilename || 'stream';
  document.getElementById('container').value = s.defaultContainer || 'mkv';
  document.getElementById('connections').value = String(s.connections ?? 'auto');
  document.getElementById('live-global-job-conn').value = String(state?.companion?.settings?.maxConnectionsPerJob ?? s.connections ?? 'auto');
  document.getElementById('live-global-host-conn').value = String(state?.companion?.settings?.maxConnectionsPerHost ?? s.maxConnectionsPerHost ?? 'auto');
  document.getElementById('live-max-jobs').value = String(state?.companion?.settings?.maxConcurrentJobs ?? s.maxConcurrentJobs ?? 3);
  document.getElementById('live-ua-mode').value = s.userAgentMode || 'browser';
  document.getElementById('live-custom-ua').value = s.customUserAgent || '';
  document.getElementById('live-custom-ua').classList.toggle('hidden', (s.userAgentMode || 'browser') !== 'custom');
  document.getElementById('meta-strip').checked = s.stripMetadata !== false;
  document.getElementById('meta-embed-url').checked = s.embedSourceUrl !== false;
  document.getElementById('meta-title').value = '';
  document.getElementById('meta-video-title').value = s.defaultVideoTitle ?? '';
  document.getElementById('meta-source-url').value = state?.tab?.url || '';
  document.getElementById('meta-comment').value = s.defaultMetadataComment || '';
  document.getElementById('thumb-url').value = state?.pageMeta?.thumbnailUrl || '';
  document.getElementById('thumb-mode').value = s.defaultThumbnailMode || (state?.pageMeta?.thumbnailUrl ? 'website' : 'none');
  document.getElementById('thumb-sidecar').checked = Boolean(s.defaultThumbnailSaveSidecar);

  renderManagerCompanion(state?.companion, s.port || 8770);

  let chosen = (state?.accepted || []).find((st) => st.url === streamUrl) || state?.accepted?.[0];
  if (chosen && state?.companion?.ok && (!chosen.variants?.length) && (chosen.streamType === 'hls' || chosen.streamType === 'dash')) {
    const probed = await api.runtime.sendMessage({ type: 'probeStream', tabId, url: chosen.url, headers: chosen.headers });
    if (probed?.ok) chosen = { ...chosen, ...probed };
  }
  // Merge standalone detected subtitle candidates from the tab so they appear with language dropdowns
  if (chosen) {
    const existingSubs = Array.isArray(chosen.subtitleTracks) ? [...chosen.subtitleTracks] : [];
    const seenSubUrls = new Set(existingSubs.map((t) => t?.url).filter(Boolean));
    for (const c of state?.accepted || []) {
      if (c?.streamType === 'subtitle' && c.url && !seenSubUrls.has(c.url)) {
        seenSubUrls.add(c.url);
        existingSubs.push({ url: c.url, format: c.extension || 'vtt', language: c.language || '', name: c.title || 'Subtitles' });
      }
    }
    chosen = { ...chosen, subtitleTracks: existingSubs };
  }
  renderTracks(chosen || {});

  const [jobsRes, tabsRes] = await Promise.all([
    api.runtime.sendMessage({ type: 'getJobs' }),
    api.runtime.sendMessage({ type: 'getAllTabsStreams' }),
  ]);
  if (jobsRes?.ok) renderJobs(jobsRes.jobs, jobsRes.hosts);
  if (tabsRes?.ok) renderAllTabs(tabsRes.tabs);
}

document.getElementById('connections-auto-btn')?.addEventListener('click', () => {
  document.getElementById('connections').value = 'auto';
});

document.getElementById('apply-preset-btn')?.addEventListener('click', () => {
  const pid = document.getElementById('preset-select').value;
  if (!pid) return;
  applyPresetToTrackPicker(pid);
  document.getElementById('lookup-meta-info').textContent = `Applied preset "${pid}" to filename and stream names.`;
});

document.getElementById('lookup-meta-btn')?.addEventListener('click', async () => {
  const infoEl = document.getElementById('lookup-meta-info');
  if (!api) {
    infoEl.textContent = 'Demo: Show · Dexter S04E01 — DE: "Ein Traum wird wahr" / EN: "Living the Dream"';
    return;
  }
  infoEl.textContent = 'Looking up Movie / Show metadata…';
  const rawTitle = lastTabState?.pageMeta?.videoTitle || lastTabState?.pageMeta?.ogTitle || lastTabState?.tab?.title || document.getElementById('filename').value;
  const res = await api.runtime.sendMessage({
    type: 'lookupMetadata',
    payload: {
      title: rawTitle,
      pageUrl: lastTabState?.tab?.url || '',
      online: loadedSettings.enableMetadataLookup !== false,
    },
  });
  if (!res?.ok) {
    infoEl.textContent = `Metadata lookup failed: ${res?.error || 'companion offline'}`;
    return;
  }
  lastLookupMeta = res;
  const kindLabel = res.kind === 'show'
    ? `📺 Show: ${res.showname} S${String(res.season ?? 0).padStart(2, '0')}E${String(res.episode ?? 0).padStart(2, '0')}${res.episodename ? ` — ${res.episodename}` : ''}`
    : `🎬 Movie: ${res.name}${res.year ? ` (${res.year})` : ''}`;
  infoEl.textContent = `${kindLabel}${res.imdbId ? ` · ${res.imdbId}` : ''} (${res.source})`;
  const pid = document.getElementById('preset-select').value || lastTabState?.effective?.templatePresetId || loadedSettings.defaultPresetId || 'bilingual-de-en';
  document.getElementById('preset-select').value = pid;
  applyPresetToTrackPicker(pid, res);
});

document.getElementById('live-ua-mode')?.addEventListener('change', (e) => {
  document.getElementById('live-custom-ua')?.classList.toggle('hidden', e.target.value !== 'custom');
});

document.getElementById('apply-live-net-btn')?.addEventListener('click', async () => {
  if (!api) return;
  const perJob = parseConnInput(document.getElementById('live-global-job-conn').value, 'auto');
  const perHost = parseConnInput(document.getElementById('live-global-host-conn').value, 'auto');
  const maxJobs = Math.max(1, Math.min(8, parseInt(document.getElementById('live-max-jobs').value, 10) || 3));
  const userAgentMode = document.getElementById('live-ua-mode').value || 'browser';
  const customUserAgent = document.getElementById('live-custom-ua').value.trim();

  await api.runtime.sendMessage({
    type: 'saveSettings',
    settings: {
      connections: perJob,
      maxConnectionsPerHost: perHost,
      maxConcurrentJobs: maxJobs,
      userAgentMode,
      customUserAgent,
    },
  });
  const cRes = await api.runtime.sendMessage({
    type: 'updateCompanionSettings',
    settings: {
      maxConnectionsPerJob: perJob,
      maxConnectionsPerHost: perHost,
      maxConcurrentJobs: maxJobs,
    },
  });
  document.getElementById('live-net-status').textContent = cRes?.ok
    ? `Applied live (file: ${perJob}, host: ${perHost}, files: ${maxJobs}, UA: ${userAgentMode})`
    : `Saved settings (companion offline)`;
  if (cRes?.hosts) renderHostLimits(cRes.hosts);
});

document.getElementById('batch-select-all')?.addEventListener('click', () => {
  const cbs = [...document.querySelectorAll('input[data-tab-batch-idx]:not(:disabled)')];
  const anyUnchecked = cbs.some((c) => !c.checked);
  for (const c of cbs) c.checked = anyUnchecked;
});

document.getElementById('batch-download')?.addEventListener('click', async () => {
  if (!api) return;
  const statusEl = document.getElementById('batch-status');
  const container = document.getElementById('batch-container').value || 'mkv';
  const checked = [...document.querySelectorAll('input[data-tab-batch-idx]:checked')];
  if (checked.length === 0) {
    statusEl.textContent = 'Select at least one tab to download.';
    return;
  }
  let queued = 0;
  for (const cb of checked) {
    const t = allOpenTabs[parseInt(cb.dataset.tabBatchIdx, 10)];
    let s = (t?.accepted || []).find((x) => !x.drm);
    if (!s) continue;
    if ((!s.variants?.length) && (s.streamType === 'hls' || s.streamType === 'dash')) {
      const probed = await api.runtime.sendMessage({ type: 'probeStream', tabId: t.tabId, url: s.url, headers: s.headers || {} });
      if (probed?.ok) s = { ...s, ...probed };
    }
    if (s.drm) continue;
    const domRule = t.effective || {};
    const prefs = {
      ...userPreferences,
      ...(Array.isArray(domRule.preferredResolutions) && domRule.preferredResolutions.length ? { preferredResolutions: domRule.preferredResolutions } : {}),
      ...(Array.isArray(domRule.preferredAudioLanguages) && domRule.preferredAudioLanguages.length ? { preferredAudioLanguages: domRule.preferredAudioLanguages } : {}),
    };
    const best = pickPreferredVariant(s.variants || [], prefs);
    const pickedAudio = pickPreferredTracks(s.audioTracks || [], prefs.preferredAudioLanguages, { selectAllMatching: true });
    const pickedSubs = pickPreferredTracks(s.subtitleTracks || [], prefs.preferredSubtitleLanguages, { selectAllMatching: true });
    const job = {
      sourceUrl: s.url,
      container,
      filename: t.suggestedFilename || 'stream',
      connections: parseConnInput(document.getElementById('connections').value, 'auto'),
      headers: s.headers || {},
      video: { url: best?.url || s.url, type: best?.type || s.streamType || 'progressive', initUrl: best?.initUrl, segments: best?.segments, drm: s.drm },
      audio: pickedAudio,
      subtitles: pickedSubs,
    };
    const r = await api.runtime.sendMessage({ type: 'startDownload', tabId: t.tabId, job });
    if (r?.ok) queued += 1;
  }
  statusEl.textContent = `Queued ${queued} download(s) from selected tabs.`;
  const jobsRes = await api.runtime.sendMessage({ type: 'getJobs' });
  if (jobsRes?.ok) renderJobs(jobsRes.jobs);
});

document.getElementById('dl-select-all')?.addEventListener('click', () => {
  if (selectedJobIds.size === lastJobs.length && lastJobs.length > 0) {
    selectedJobIds.clear();
  } else {
    for (const j of lastJobs) selectedJobIds.add(j.id);
  }
  renderJobs(lastJobs);
});

document.getElementById('dl-abort-selected')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (selectedJobIds.has(j.id) && ['queued', 'probing', 'downloading', 'recording', 'muxing'].includes(j.state)) {
      await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
    }
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs);
});

document.getElementById('dl-remove-selected')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (!selectedJobIds.has(j.id)) continue;
    if (['queued', 'probing', 'downloading', 'recording', 'muxing'].includes(j.state)) {
      await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
    }
    await api.runtime.sendMessage({ type: 'deleteJob', jobId: j.id });
    selectedJobIds.delete(j.id);
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs);
});

document.getElementById('dl-abort-all')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (['queued', 'probing', 'downloading', 'recording', 'muxing'].includes(j.state)) {
      await api.runtime.sendMessage({ type: 'cancelJob', jobId: j.id });
    }
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs);
});

document.getElementById('clear-finished')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (j.state === 'done' || j.state === 'failed' || j.state === 'cancelled') {
      await api.runtime.sendMessage({ type: 'deleteJob', jobId: j.id });
    }
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs);
});

document.getElementById('start-btn').addEventListener('click', async () => {
  if (!api || !activeStream) return;
  if (activeStream.drm) {
    document.getElementById('status').textContent = 'DRM-protected streams cannot be downloaded.';
    return;
  }
  const vIdx = parseInt(document.querySelector('input[name="video"]:checked')?.value || '0', 10);
  const variants = activeStream.variants?.length ? activeStream.variants : [{ url: activeStream.url, type: activeStream.streamType }];
  const video = variants[vIdx] ? { ...variants[vIdx], type: variants[vIdx].type || activeStream.streamType } : null;
  const audio = [...document.querySelectorAll('input[data-audio-idx]:checked')].map((el) => {
    const idx = parseInt(el.dataset.audioIdx, 10);
    const track = { ...activeStream.audioTracks[idx] };
    const sel = document.querySelector(`select[data-audio-lang-idx="${idx}"]`);
    if (sel?.value) track.language = sel.value;
    else if (track.language) track.language = normalizeIso639(track.language) || track.language;
    const tInp = document.querySelector(`input[data-audio-title-idx="${idx}"]`);
    if (tInp) track.title = tInp.value.trim();
    return track;
  });
  const subtitles = [...document.querySelectorAll('input[data-sub-idx]:checked')].map((el) => {
    const idx = parseInt(el.dataset.subIdx, 10);
    const track = { ...activeStream.subtitleTracks[idx] };
    const sel = document.querySelector(`select[data-sub-lang-idx="${idx}"]`);
    if (sel?.value) track.language = sel.value;
    else if (track.language) track.language = normalizeIso639(track.language) || track.language;
    const tInp = document.querySelector(`input[data-sub-title-idx="${idx}"]`);
    if (tInp) track.title = tInp.value.trim();
    return track;
  });
  const muxedAudioLang = document.querySelector('select[data-muxed-audio-lang]')?.value || '';
  const muxedAudioTitle = document.querySelector('input[data-muxed-audio-title]')?.value?.trim();
  const videoLang = document.querySelector(`select[data-video-lang-idx="${vIdx}"]`)?.value || '';
  const filename = document.getElementById('filename').value.trim() || 'stream';
  const metaTitleInput = document.getElementById('meta-title').value.trim();
  const thumbMode = document.getElementById('thumb-mode').value || 'none';

  const job = {
    sourceUrl: activeStream.url,
    container: document.getElementById('container').value,
    filename,
    connections: parseConnInput(document.getElementById('connections').value, 'auto'),
    headers: activeStream.headers || {},
    video,
    audio,
    subtitles,
    ...(videoLang ? { videoLanguage: videoLang } : {}),
    ...(muxedAudioLang ? { videoAudioLanguage: muxedAudioLang } : {}),
    ...(muxedAudioTitle ? { videoAudioTitle: muxedAudioTitle } : {}),
    metadata: {
      stripExisting: document.getElementById('meta-strip').checked,
      title: metaTitleInput || filename,
      videoTitle: document.getElementById('meta-video-title').value.trim(),
      sourceUrl: document.getElementById('meta-source-url').value.trim() || activeStream.url,
      embedSourceUrl: document.getElementById('meta-embed-url').checked,
      comment: document.getElementById('meta-comment').value.trim(),
    },
    ...(thumbMode !== 'none'
      ? {
          thumbnail: {
            mode: thumbMode,
            url: document.getElementById('thumb-url').value.trim(),
            fallbackGenerate: true,
            timestampSeconds: Math.max(0, parseInt(document.getElementById('thumb-ts').value, 10) || 5),
            embed: document.getElementById('thumb-embed').checked,
            saveSidecar: document.getElementById('thumb-sidecar').checked,
          },
        }
      : {}),
  };
  const res = await api.runtime.sendMessage({ type: 'startDownload', job });
  document.getElementById('status').textContent = res?.ok
    ? (res.deduplicated ? `Already in queue: ${job.filename}.${job.container}` : `Queued ${job.filename}.${job.container}`)
    : `Error: ${res?.error}`;
  const jobsRes = await api.runtime.sendMessage({ type: 'getJobs' });
  if (jobsRes?.ok) renderJobs(jobsRes.jobs);
});

document.getElementById('refresh-btn').addEventListener('click', () => api && initLive());

if (api) {
  initLive();
  setInterval(async () => {
    const r = await api.runtime.sendMessage({ type: 'getJobs' });
    if (r?.ok) renderJobs(r.jobs, r.hosts);
  }, 1500);
} else {
  populatePresetDropdown([], 'bilingual-de-en');
  renderManagerCompanion(DEMO_DATA.companion, 8770);
  document.getElementById('filename').value = DEMO_DATA.suggestedFilename;
  renderTracks(DEMO_DATA.stream);
  renderJobs(DEMO_DATA.jobs, {
    'cdn1.example.org': {
      host: 'cdn1.example.org',
      requested: 100,
      effective: 4,
      autoAdjusted: true,
      reason: 'Bandwidth saturated at 4 concurrent segments (18.4 MiB/s plateau)',
    },
  });
  renderAllTabs([
    { tabId: 1, host: 'video.example.org', suggestedFilename: 'Alpine Winter Documentary', accepted: [{ streamType: 'hls', drm: false }] },
    { tabId: 2, host: 'video.example.org', suggestedFilename: 'Episode 02 - Summit', accepted: [{ streamType: 'hls', drm: false, autoQueued: true }] },
  ]);
}
