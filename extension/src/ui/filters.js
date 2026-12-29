// Per-domain filter rule master-detail editor, cloning & audio count rules (live + demo mode).
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  normalizeHostPattern,
  normalizeAudioConstraint,
  buildAudioConstraintFields,
  cloneDomainRule,
} from '../domain/filters.js';
import { deriveFilename } from '../domain/naming.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_CONFIG = {
  global: { ...DEFAULT_GLOBAL_FILTER },
  domains: {
    '*.example.org': {
      enabled: true,
      minSizeBytes: 524288,
      minDurationSeconds: 15,
      minHeight: 240,
      requireVideo: true,
      minAudioTracks: 1,
      maxAudioTracks: 1,
      requireAudio: true,
      autoDownload: true,
      allowedTypes: ['hls'],
    },
    'dual-audio.example.net': {
      enabled: true,
      minHeight: 720,
      requireVideo: true,
      minAudioTracks: 2,
      maxAudioTracks: 2,
      requireAudio: true,
      allowedTypes: ['hls', 'dash'],
    },
    'news.clip-site.example': { enabled: true, minSizeBytes: 2097152, minDurationSeconds: 60 },
    'ads.tracker.example': { enabled: false },
  },
};

let config = structuredClone(DEMO_CONFIG);
let prefs = {
  defaultContainer: 'mkv',
  filenameTemplate: '{show} - {season}x{episode:00} ({vcodec}).{channels}.{ext}',
  cleanTitle: true,
  stripMetadata: true,
  embedSourceUrl: true,
  defaultVideoTitle: '',
  defaultMetadataComment: '',
  defaultThumbnailMode: 'none',
  defaultThumbnailSaveSidecar: false,
  connections: 'auto',
  maxConnectionsPerHost: 'auto',
  maxConcurrentJobs: 3,
  userAgentMode: 'browser',
  customUserAgent: '',
  preferredResolutions: ['2160p', '1080p', '720p', '480p'],
  preferredAudioLanguages: ['deu', 'eng'],
  preferredSubtitleLanguages: ['deu', 'eng'],
};

let selectedDomainKey = null; // null = creating a new rule
let searchQuery = '';

function setStatus(msg) {
  const el = document.getElementById('status');
  if (el) el.textContent = msg || '';
}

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

function syncAudioInputs(prefix) {
  const mode = document.getElementById(`${prefix}-audio-mode`).value;
  const nWrap = document.getElementById(`${prefix}-audio-n-wrap`);
  const nLabel = document.getElementById(`${prefix}-audio-n-label`);
  const maxWrap = document.getElementById(`${prefix}-audio-max-wrap`);
  const nInput = document.getElementById(`${prefix}-audio-n`);
  const maxInput = document.getElementById(`${prefix}-audio-max`);
  const summary = document.getElementById(`${prefix}-audio-summary`);

  const showN = mode === 'exact' || mode === 'at_least' || mode === 'at_most' || mode === 'range';
  const showMax = mode === 'range';
  nWrap.classList.toggle('hidden', !showN);
  maxWrap.classList.toggle('hidden', !showMax);

  if (mode === 'range') nLabel.textContent = 'Min:';
  else if (mode === 'at_least') nLabel.textContent = 'Min:';
  else if (mode === 'at_most') nLabel.textContent = 'Max:';
  else nLabel.textContent = 'Count:';

  const nVal = Math.max(0, parseInt(nInput.value, 10) || 0);
  const mVal = Math.max(0, parseInt(maxInput.value, 10) || 0);
  const texts = {
    inherit: 'Inherits the global audio stream count rule.',
    any: 'Allows any number of audio streams (including muted or multi-audio).',
    none: 'Matches only streams with 0 audio tracks (video-only).',
    exact: `Requires exactly ${nVal} audio stream${nVal === 1 ? '' : 's'}.`,
    at_least: `Requires at least ${nVal} audio stream${nVal === 1 ? '' : 's'}.`,
    at_most: `Allows at most ${nVal} audio stream${nVal === 1 ? '' : 's'}.`,
    range: `Requires between ${Math.min(nVal, mVal)} and ${Math.max(nVal, mVal)} audio streams.`,
  };
  if (summary) summary.textContent = texts[mode] || '';
}

function setAudioInputsFromRule(prefix, rule, inheritWhenUnset) {
  const c = normalizeAudioConstraint(rule || {}, { inheritWhenUnset });
  document.getElementById(`${prefix}-audio-mode`).value = c.mode;
  if (c.mode === 'exact' || c.mode === 'at_least') {
    document.getElementById(`${prefix}-audio-n`).value = String(c.min ?? 1);
  } else if (c.mode === 'at_most') {
    document.getElementById(`${prefix}-audio-n`).value = String(c.max ?? 1);
  } else if (c.mode === 'range') {
    document.getElementById(`${prefix}-audio-n`).value = String(c.min ?? 1);
    document.getElementById(`${prefix}-audio-max`).value = String(c.max ?? 2);
  }
  syncAudioInputs(prefix);
}

function readAudioFields(prefix) {
  const mode = document.getElementById(`${prefix}-audio-mode`).value;
  const n = document.getElementById(`${prefix}-audio-n`).value;
  const max = document.getElementById(`${prefix}-audio-max`).value;
  return buildAudioConstraintFields(mode, n, max);
}

function hideCloneBar() {
  document.getElementById('clone-bar')?.classList.add('hidden');
  const inp = document.getElementById('clone-target-input');
  if (inp) inp.value = '';
}

function openCloneBar(sourcePattern) {
  if (!sourcePattern || !config.domains?.[sourcePattern]) return;
  selectedDomainKey = sourcePattern;
  loadDomainRuleIntoForm(sourcePattern, config.domains[sourcePattern], '');
  renderDomainGrid();
  document.getElementById('clone-source-label').textContent = sourcePattern;
  const bar = document.getElementById('clone-bar');
  bar.classList.remove('hidden');
  const inp = document.getElementById('clone-target-input');
  inp.value = '';
  inp.focus();
}

function loadDomainRuleIntoForm(pattern, rule = {}, bannerMsg = '') {
  hideCloneBar();
  const isExisting = Boolean(pattern && config.domains?.[pattern]);
  selectedDomainKey = isExisting ? pattern : null;

  document.getElementById('editor-title').textContent = isExisting
    ? `Editing: ${pattern}`
    : (pattern ? `New Rule: ${pattern}` : 'New Domain Rule');
  const badge = document.getElementById('editor-badge');
  if (badge) {
    badge.textContent = isExisting ? (rule.enabled === false ? 'Muted' : 'Saved') : 'New';
    badge.className = `badge ${isExisting ? (rule.enabled === false ? 'drm' : 'mp4') : 'muted'}`;
  }
  document.getElementById('editor-clone-btn').disabled = !isExisting;

  document.getElementById('d-pattern').value = pattern || '';
  document.getElementById('d-enabled').checked = rule.enabled !== false;
  document.getElementById('d-min-size').value = rule.minSizeBytes !== undefined ? String(Math.round(rule.minSizeBytes / 1024)) : '';
  document.getElementById('d-min-dur').value = rule.minDurationSeconds !== undefined ? String(rule.minDurationSeconds) : '';
  document.getElementById('d-min-height').value = rule.minHeight !== undefined && rule.minHeight !== null ? String(rule.minHeight) : '';
  document.getElementById('d-req-video').checked = Boolean(rule.requireVideo);
  document.getElementById('d-auto-download').checked = Boolean(rule.autoDownload);
  document.getElementById('d-hide-drm').value = rule.hideDrm === undefined ? 'inherit' : (rule.hideDrm ? 'hide' : 'show');
  setAudioInputsFromRule('d', rule, true);

  document.getElementById('d-allow-patterns').value = (rule.allowedUrlPatterns || []).join('\n');
  document.getElementById('d-block-patterns').value = (rule.blockedUrlPatterns || []).join('\n');
  document.getElementById('d-pref-res').value = (rule.preferredResolutions || []).join(', ');
  document.getElementById('d-pref-audio').value = (rule.preferredAudioLanguages || []).join(', ');

  const allowed = new Set(Array.isArray(rule.allowedTypes) ? rule.allowedTypes : []);
  for (const cb of document.querySelectorAll('#d-types input[type="checkbox"]')) {
    cb.checked = allowed.has(cb.value);
  }

  const banner = document.getElementById('draft-banner');
  if (banner) banner.textContent = bannerMsg || '';
  updateToolbarSelectionButtons();
}

function updateToolbarSelectionButtons() {
  const hasSel = Boolean(selectedDomainKey && config.domains?.[selectedDomainKey]);
  document.getElementById('clone-selected-btn').disabled = !hasSel;
  document.getElementById('toggle-selected-btn').disabled = !hasSel;
  document.getElementById('delete-selected-btn').disabled = !hasSel;
  document.getElementById('editor-clone-btn').disabled = !hasSel;
  if (hasSel) {
    const muted = config.domains[selectedDomainKey]?.enabled === false;
    document.getElementById('toggle-selected-btn').textContent = muted ? 'Enable selected' : 'Mute selected';
  } else {
    document.getElementById('toggle-selected-btn').textContent = 'Mute / Enable';
  }
}

function renderDomainGrid() {
  const entries = Object.entries(config.domains || {});
  document.getElementById('domain-count').textContent = String(entries.length);

  const q = searchQuery.trim().toLowerCase();
  const filtered = q
    ? entries.filter(([pat]) => pat.toLowerCase().includes(q))
    : entries;

  const tbody = document.getElementById('domain-rows');
  tbody.innerHTML = '';
  if (filtered.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'muted';
    td.style.padding = '14px 10px';
    td.textContent = entries.length === 0
      ? 'No per-domain overrides yet. Click "+ New rule" to create one.'
      : `No domain rules match "${searchQuery}".`;
    tr.appendChild(td);
    tbody.appendChild(tr);
    updateToolbarSelectionButtons();
    return;
  }

  for (const [pattern, rule] of filtered) {
    const tr = document.createElement('tr');
    if (pattern === selectedDomainKey) tr.classList.add('selected');
    tr.addEventListener('click', () => {
      loadDomainRuleIntoForm(pattern, rule, '');
      renderDomainGrid();
    });

    const muted = rule.enabled === false;
    const types = Array.isArray(rule.allowedTypes) && rule.allowedTypes.length > 0
      ? rule.allowedTypes.map((t) => t.toUpperCase()).join(', ')
      : 'inherit';

    const qual = [];
    if (rule.requireVideo) qual.push('Video');
    if (rule.minHeight > 0) qual.push(`≥${rule.minHeight}p`);
    if (rule.minSizeBytes !== undefined) qual.push(`≥${Math.round(rule.minSizeBytes / 1024)} KiB`);
    if (rule.minDurationSeconds !== undefined) qual.push(`≥${rule.minDurationSeconds}s`);

    const audio = normalizeAudioConstraint(rule, { inheritWhenUnset: true });
    const audioBadgeClass = audio.mode === 'inherit' ? 'muted' : (audio.mode === 'none' ? 'live' : 'mp4');

    const tdDom = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = pattern;
    tdDom.appendChild(strong);

    const tdStatus = document.createElement('td');
    tdStatus.innerHTML = `<span class="badge ${muted ? 'drm' : 'mp4'}">${muted ? 'Muted' : 'Active'}</span>${rule.autoDownload ? ' <span class="badge">AUTO</span>' : ''}`;

    const tdTypes = document.createElement('td');
    tdTypes.textContent = types;

    const tdQual = document.createElement('td');
    tdQual.textContent = qual.length ? qual.join(' · ') : 'inherit';

    const tdAudio = document.createElement('td');
    const ab = document.createElement('span');
    ab.className = `badge ${audioBadgeClass}`;
    ab.textContent = audio.label;
    tdAudio.appendChild(ab);

    const tdAct = document.createElement('td');
    tdAct.style.whiteSpace = 'nowrap';
    const cloneBtn = document.createElement('button');
    cloneBtn.className = 'btn sm secondary';
    cloneBtn.textContent = 'Clone…';
    cloneBtn.title = `Clone ${pattern} to another domain`;
    cloneBtn.onclick = (ev) => {
      ev.stopPropagation();
      openCloneBar(pattern);
    };
    tdAct.appendChild(cloneBtn);

    tr.append(tdDom, tdStatus, tdTypes, tdQual, tdAudio, tdAct);
    tbody.appendChild(tr);
  }

  updateToolbarSelectionButtons();
}

function updateTemplatePreview() {
  const tpl = document.getElementById('pref-template')?.value || '{title}';
  const clean = document.getElementById('pref-clean')?.checked !== false;
  const cont = document.getElementById('pref-container')?.value || 'mkv';
  const sample = deriveFilename({
    tabTitle: '[Grp] Example.Show.S04E01.1080p.WEB-DL.x264-TEAM',
    domain: 'videos.example.org',
    resolution: '1080p',
    vcodec: 'avc1.64002a',
    acodec: 'aac',
    channels: '6',
    lang: 'deu',
    container: cont,
    cleanTitle: clean,
    template: tpl,
  });
  const el = document.getElementById('template-preview');
  if (el) el.textContent = `Preview: ${sample}.${cont}`;
}

function renderAll() {
  const g = config.global || DEFAULT_GLOBAL_FILTER;
  document.getElementById('g-min-size').value = Math.round((g.minSizeBytes || 0) / 1024);
  document.getElementById('g-min-dur').value = g.minDurationSeconds || 0;
  document.getElementById('g-min-height').value = g.minHeight || 0;
  document.getElementById('g-patterns').value = (g.blockedUrlPatterns || []).join('\n');
  document.getElementById('g-hide-segs').checked = g.hideSegmentsWhenManifestPresent !== false;
  document.getElementById('g-req-video').checked = Boolean(g.requireVideo);
  document.getElementById('g-hide-drm').checked = Boolean(g.hideDrm);
  setAudioInputsFromRule('g', g, false);

  document.getElementById('pref-container').value = prefs.defaultContainer || 'mkv';
  document.getElementById('pref-template').value = prefs.filenameTemplate || '{title}';
  document.getElementById('pref-clean').checked = prefs.cleanTitle !== false;
  document.getElementById('pref-strip-meta').checked = prefs.stripMetadata !== false;
  document.getElementById('pref-embed-url').checked = prefs.embedSourceUrl !== false;
  document.getElementById('pref-video-title').value = prefs.defaultVideoTitle || '';
  document.getElementById('pref-meta-comment').value = prefs.defaultMetadataComment || '';
  document.getElementById('pref-thumb-mode').value = prefs.defaultThumbnailMode || 'none';
  document.getElementById('pref-thumb-sidecar').checked = Boolean(prefs.defaultThumbnailSaveSidecar);
  document.getElementById('pref-conn-job').value = String(prefs.connections ?? 'auto');
  document.getElementById('pref-conn-host').value = String(prefs.maxConnectionsPerHost ?? 'auto');
  document.getElementById('pref-max-jobs').value = String(prefs.maxConcurrentJobs ?? 3);
  document.getElementById('pref-ua-mode').value = prefs.userAgentMode || 'browser';
  document.getElementById('pref-custom-ua').value = prefs.customUserAgent || '';
  document.getElementById('pref-res').value = (prefs.preferredResolutions || []).join(', ');
  document.getElementById('pref-audio').value = (prefs.preferredAudioLanguages || []).join(', ');
  document.getElementById('pref-subs').value = (prefs.preferredSubtitleLanguages || []).join(', ');
  updateTemplatePreview();

  const keys = Object.keys(config.domains || {});
  if (selectedDomainKey && !config.domains?.[selectedDomainKey]) {
    selectedDomainKey = keys[0] || null;
  } else if (selectedDomainKey === null && keys.length > 0 && !document.getElementById('d-pattern').value.trim()) {
    selectedDomainKey = keys[0];
  }

  renderDomainGrid();
  if (selectedDomainKey && config.domains?.[selectedDomainKey]) {
    loadDomainRuleIntoForm(selectedDomainKey, config.domains[selectedDomainKey], document.getElementById('draft-banner').textContent);
    renderDomainGrid();
  }
}

function applyQueryPrefill() {
  const qs = new URLSearchParams(location.search);
  const domain = (qs.get('domain') || '').trim().toLowerCase();
  const rawDraft = qs.get('draft');
  if (!domain && !rawDraft) return;
  switchPane('pane-domains');
  if (rawDraft) {
    try {
      const draft = JSON.parse(rawDraft);
      loadDomainRuleIntoForm(
        domain,
        draft,
        `Draft rule derived from selected stream${domain ? ` for ${domain}` : ''} — adjust any field below and click Save domain rule.`,
      );
      renderDomainGrid();
      return;
    } catch {
      // ignore invalid draft JSON
    }
  }
  if (domain) {
    const resolved = resolveEffectiveFilter(domain, config);
    const matchedKey = resolved.matchedPattern;
    const existing = matchedKey ? config.domains[matchedKey] : { enabled: true };
    loadDomainRuleIntoForm(
      matchedKey || domain,
      existing,
      matchedKey
        ? `Editing existing filter rule for ${matchedKey} (matches ${domain}).`
        : `Creating a new per-domain filter rule for ${domain}.`,
    );
    renderDomainGrid();
  }
}

async function persist(msg) {
  if (api) {
    await api.runtime.sendMessage({ type: 'saveFilterConfig', filterConfig: config });
  }
  setStatus(msg);
  renderAll();
}

// Audio rule live listeners
for (const prefix of ['d', 'g']) {
  for (const suffix of ['mode', 'n', 'max']) {
    document.getElementById(`${prefix}-audio-${suffix}`)?.addEventListener('input', () => syncAudioInputs(prefix));
    document.getElementById(`${prefix}-audio-${suffix}`)?.addEventListener('change', () => syncAudioInputs(prefix));
  }
}

// Audio preset chips
for (const btn of document.querySelectorAll('#d-audio-presets [data-audio-preset]')) {
  btn.addEventListener('click', () => {
    const [mode, val] = btn.dataset.audioPreset.split(':');
    document.getElementById('d-audio-mode').value = mode;
    if (val !== undefined) document.getElementById('d-audio-n').value = val;
    syncAudioInputs('d');
  });
}

// Resolution height preset chips
for (const btn of document.querySelectorAll('#d-height-presets [data-height]')) {
  btn.addEventListener('click', () => {
    document.getElementById('d-min-height').value = btn.dataset.height;
  });
}

// Search filter
document.getElementById('domain-search').addEventListener('input', (e) => {
  searchQuery = e.target.value || '';
  renderDomainGrid();
});

// Toolbar buttons
document.getElementById('new-domain-btn').addEventListener('click', () => {
  selectedDomainKey = null;
  loadDomainRuleIntoForm('', { enabled: true }, 'Creating a new per-domain rule.');
  renderDomainGrid();
  document.getElementById('d-pattern').focus();
});

document.getElementById('clone-selected-btn').addEventListener('click', () => openCloneBar(selectedDomainKey));
document.getElementById('editor-clone-btn').addEventListener('click', () => openCloneBar(selectedDomainKey));
document.getElementById('clone-cancel-btn').addEventListener('click', hideCloneBar);

async function confirmClone() {
  const target = document.getElementById('clone-target-input').value;
  const res = cloneDomainRule(config.domains || {}, selectedDomainKey, target);
  if (!res.ok) {
    setStatus(`Clone error: ${res.error}`);
    return;
  }
  const source = selectedDomainKey;
  config.domains = res.domains;
  selectedDomainKey = res.pattern;
  hideCloneBar();
  await persist(`Cloned rule from ${source} to ${res.pattern}.`);
}

document.getElementById('clone-confirm-btn').addEventListener('click', confirmClone);
document.getElementById('clone-target-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') confirmClone();
  if (e.key === 'Escape') hideCloneBar();
});

document.getElementById('toggle-selected-btn').addEventListener('click', async () => {
  if (!selectedDomainKey || !config.domains?.[selectedDomainKey]) return;
  const cur = config.domains[selectedDomainKey];
  cur.enabled = cur.enabled === false;
  await persist(`${cur.enabled ? 'Enabled' : 'Muted'} rule for ${selectedDomainKey}.`);
});

document.getElementById('delete-selected-btn').addEventListener('click', async () => {
  if (!selectedDomainKey || !config.domains?.[selectedDomainKey]) return;
  const removed = selectedDomainKey;
  delete config.domains[removed];
  selectedDomainKey = Object.keys(config.domains)[0] || null;
  await persist(`Removed domain rule for ${removed}.`);
  if (!selectedDomainKey) {
    loadDomainRuleIntoForm('', { enabled: true }, '');
  }
});

document.getElementById('editor-reset-btn').addEventListener('click', () => {
  if (selectedDomainKey && config.domains?.[selectedDomainKey]) {
    loadDomainRuleIntoForm(selectedDomainKey, config.domains[selectedDomainKey], '');
  } else {
    loadDomainRuleIntoForm('', { enabled: true }, '');
  }
});

// Save domain rule (supports renaming the selected rule cleanly)
document.getElementById('save-domain-btn').addEventListener('click', async () => {
  const pattern = normalizeHostPattern(document.getElementById('d-pattern').value);
  if (!pattern) {
    setStatus('Enter a domain or wildcard (e.g. video.example.org or *.example.org).');
    document.getElementById('d-pattern').focus();
    return;
  }
  const audioFields = readAudioFields('d');
  const rule = {
    enabled: document.getElementById('d-enabled').checked,
    requireVideo: document.getElementById('d-req-video').checked,
    autoDownload: document.getElementById('d-auto-download').checked,
    ...audioFields,
  };
  const drmChoice = document.getElementById('d-hide-drm').value;
  if (drmChoice === 'hide') rule.hideDrm = true;
  else if (drmChoice === 'show') rule.hideDrm = false;

  const sz = document.getElementById('d-min-size').value.trim();
  const dur = document.getElementById('d-min-dur').value.trim();
  const minH = document.getElementById('d-min-height').value.trim();
  if (sz !== '') rule.minSizeBytes = Math.max(0, parseInt(sz, 10) || 0) * 1024;
  if (dur !== '') rule.minDurationSeconds = Math.max(0, parseInt(dur, 10) || 0);
  if (minH !== '') rule.minHeight = Math.max(0, parseInt(minH, 10) || 0);

  const pickedTypes = [...document.querySelectorAll('#d-types input[type="checkbox"]:checked')].map((el) => el.value);
  if (pickedTypes.length > 0) rule.allowedTypes = pickedTypes;
  const allowPats = document.getElementById('d-allow-patterns').value.split('\n').map((s) => s.trim()).filter(Boolean);
  if (allowPats.length > 0) rule.allowedUrlPatterns = allowPats;
  const blockPats = document.getElementById('d-block-patterns').value.split('\n').map((s) => s.trim()).filter(Boolean);
  if (blockPats.length > 0) rule.blockedUrlPatterns = blockPats;
  const dRes = document.getElementById('d-pref-res').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (dRes.length > 0) rule.preferredResolutions = dRes;
  const dAud = document.getElementById('d-pref-audio').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (dAud.length > 0) rule.preferredAudioLanguages = dAud;

  if (selectedDomainKey && selectedDomainKey !== pattern && config.domains?.[selectedDomainKey]) {
    delete config.domains[selectedDomainKey];
  }
  config.domains[pattern] = rule;
  selectedDomainKey = pattern;
  document.getElementById('draft-banner').textContent = '';
  await persist(`Saved rule for ${pattern}.`);
});

// Save global defaults
document.getElementById('save-global').addEventListener('click', async () => {
  const audioFields = readAudioFields('g');
  config.global = {
    ...config.global,
    minSizeBytes: Math.max(0, parseInt(document.getElementById('g-min-size').value, 10) || 0) * 1024,
    minDurationSeconds: Math.max(0, parseInt(document.getElementById('g-min-dur').value, 10) || 0),
    minHeight: Math.max(0, parseInt(document.getElementById('g-min-height').value, 10) || 0),
    blockedUrlPatterns: document.getElementById('g-patterns').value.split('\n').map((s) => s.trim()).filter(Boolean),
    hideSegmentsWhenManifestPresent: document.getElementById('g-hide-segs').checked,
    requireVideo: document.getElementById('g-req-video').checked,
    hideDrm: document.getElementById('g-hide-drm').checked,
    ...audioFields,
  };
  await persist('Saved global filter defaults.');
});

// Save template & track preferences
document.getElementById('pref-template').addEventListener('input', updateTemplatePreview);
document.getElementById('pref-clean').addEventListener('change', updateTemplatePreview);
document.getElementById('pref-container').addEventListener('change', updateTemplatePreview);

document.getElementById('save-prefs').addEventListener('click', async () => {
  const splitList = (id) => document.getElementById(id).value.split(',').map((s) => s.trim()).filter(Boolean);
  const parseConn = (id) => {
    const s = document.getElementById(id).value.trim().toLowerCase();
    if (!s || s === 'auto') return 'auto';
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? Math.max(1, Math.min(128, n)) : 'auto';
  };
  prefs = {
    defaultContainer: document.getElementById('pref-container').value || 'mkv',
    filenameTemplate: document.getElementById('pref-template').value.trim() || '{title}',
    cleanTitle: document.getElementById('pref-clean').checked,
    stripMetadata: document.getElementById('pref-strip-meta').checked,
    embedSourceUrl: document.getElementById('pref-embed-url').checked,
    defaultVideoTitle: document.getElementById('pref-video-title').value.trim(),
    defaultMetadataComment: document.getElementById('pref-meta-comment').value.trim(),
    defaultThumbnailMode: document.getElementById('pref-thumb-mode').value || 'none',
    defaultThumbnailSaveSidecar: document.getElementById('pref-thumb-sidecar').checked,
    connections: parseConn('pref-conn-job'),
    maxConnectionsPerHost: parseConn('pref-conn-host'),
    maxConcurrentJobs: Math.max(1, Math.min(8, parseInt(document.getElementById('pref-max-jobs').value, 10) || 3)),
    userAgentMode: document.getElementById('pref-ua-mode').value || 'browser',
    customUserAgent: document.getElementById('pref-custom-ua').value.trim(),
    preferredResolutions: splitList('pref-res'),
    preferredAudioLanguages: splitList('pref-audio'),
    preferredSubtitleLanguages: splitList('pref-subs'),
  };
  if (api) {
    await api.runtime.sendMessage({
      type: 'saveSettings',
      settings: {
        defaultContainer: prefs.defaultContainer,
        filenameTemplate: prefs.filenameTemplate,
        cleanTitle: prefs.cleanTitle,
        stripMetadata: prefs.stripMetadata,
        embedSourceUrl: prefs.embedSourceUrl,
        defaultVideoTitle: prefs.defaultVideoTitle,
        defaultMetadataComment: prefs.defaultMetadataComment,
        defaultThumbnailMode: prefs.defaultThumbnailMode,
        defaultThumbnailSaveSidecar: prefs.defaultThumbnailSaveSidecar,
        connections: prefs.connections,
        maxConnectionsPerHost: prefs.maxConnectionsPerHost,
        maxConcurrentJobs: prefs.maxConcurrentJobs,
        userAgentMode: prefs.userAgentMode,
        customUserAgent: prefs.customUserAgent,
        preferences: {
          preferredResolutions: prefs.preferredResolutions,
          preferredAudioLanguages: prefs.preferredAudioLanguages,
          preferredSubtitleLanguages: prefs.preferredSubtitleLanguages,
          selectAllPreferredAudio: true,
          selectAllPreferredSubtitles: true,
        },
      },
    });
    await api.runtime.sendMessage({
      type: 'updateCompanionSettings',
      settings: {
        maxConnectionsPerJob: prefs.connections,
        maxConnectionsPerHost: prefs.maxConnectionsPerHost,
        maxConcurrentJobs: prefs.maxConcurrentJobs,
      },
    }).catch(() => {});
  }
  setStatus('Saved template, container, metadata, concurrency & User-Agent defaults.');
});

if (api) {
  Promise.all([
    api.runtime.sendMessage({ type: 'getFilterConfig' }),
    api.runtime.sendMessage({ type: 'getTabState' }),
  ]).then(([fRes, tRes]) => {
    if (fRes?.ok && fRes.filterConfig) config = fRes.filterConfig;
    if (tRes?.settings) {
      prefs = {
        defaultContainer: tRes.settings.defaultContainer || 'mkv',
        filenameTemplate: tRes.settings.filenameTemplate || '{title}',
        cleanTitle: tRes.settings.cleanTitle !== false,
        stripMetadata: tRes.settings.stripMetadata !== false,
        embedSourceUrl: tRes.settings.embedSourceUrl !== false,
        defaultVideoTitle: tRes.settings.defaultVideoTitle || '',
        defaultMetadataComment: tRes.settings.defaultMetadataComment || '',
        defaultThumbnailMode: tRes.settings.defaultThumbnailMode || 'none',
        defaultThumbnailSaveSidecar: Boolean(tRes.settings.defaultThumbnailSaveSidecar),
        connections: tRes.settings.connections ?? 'auto',
        maxConnectionsPerHost: tRes.settings.maxConnectionsPerHost ?? 'auto',
        maxConcurrentJobs: tRes.settings.maxConcurrentJobs ?? 3,
        userAgentMode: tRes.settings.userAgentMode || 'browser',
        customUserAgent: tRes.settings.customUserAgent || '',
        preferredResolutions: tRes.settings.preferences?.preferredResolutions || ['2160p', '1080p', '720p', '480p'],
        preferredAudioLanguages: tRes.settings.preferences?.preferredAudioLanguages || ['deu', 'eng'],
        preferredSubtitleLanguages: tRes.settings.preferences?.preferredSubtitleLanguages || ['deu', 'eng'],
      };
    }
    renderAll();
    applyQueryPrefill();
  });
} else {
  renderAll();
  applyQueryPrefill();
}
