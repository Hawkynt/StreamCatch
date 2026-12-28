// Per-domain filter rule editor (live + demo mode).
import { DEFAULT_GLOBAL_FILTER, resolveEffectiveFilter } from '../domain/filters.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_CONFIG = {
  global: { ...DEFAULT_GLOBAL_FILTER },
  domains: {
    '*.example.org': { enabled: true, minSizeBytes: 524288, minDurationSeconds: 15, minHeight: 240, requireVideo: true, requireAudio: true, autoDownload: true, allowedTypes: ['hls'] },
    'news.clip-site.example': { enabled: true, minSizeBytes: 2097152, minDurationSeconds: 60 },
    'ads.tracker.example': { enabled: false },
  },
};

let config = structuredClone(DEMO_CONFIG);
let prefs = {
  filenameTemplate: '{show} - {season}x{episode:00} ({vcodec}).{channels}.{ext}',
  cleanTitle: true,
  preferredResolutions: ['2160p', '1080p', '720p', '480p'],
  preferredAudioLanguages: ['deu', 'eng'],
  preferredSubtitleLanguages: ['deu', 'eng'],
};

function loadDomainRuleIntoForm(pattern, rule = {}, bannerMsg = '') {
  document.getElementById('d-pattern').value = pattern || '';
  document.getElementById('d-enabled').checked = rule.enabled !== false;
  document.getElementById('d-min-size').value = rule.minSizeBytes !== undefined ? String(Math.round(rule.minSizeBytes / 1024)) : '';
  document.getElementById('d-min-dur').value = rule.minDurationSeconds !== undefined ? String(rule.minDurationSeconds) : '';
  document.getElementById('d-min-height').value = rule.minHeight ? String(rule.minHeight) : '';
  document.getElementById('d-req-video').checked = Boolean(rule.requireVideo);
  document.getElementById('d-req-audio').checked = Boolean(rule.requireAudio);
  document.getElementById('d-auto-download').checked = Boolean(rule.autoDownload);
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
}

function applyQueryPrefill() {
  const qs = new URLSearchParams(location.search);
  const domain = (qs.get('domain') || '').trim().toLowerCase();
  const rawDraft = qs.get('draft');
  if (!domain && !rawDraft) return;
  if (rawDraft) {
    try {
      const draft = JSON.parse(rawDraft);
      loadDomainRuleIntoForm(
        domain,
        draft,
        `Draft rule derived from selected stream${domain ? ` for ${domain}` : ''} — adjust any field below and click Save domain rule.`,
      );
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
  }
}

function render() {
  const g = config.global;
  document.getElementById('g-min-size').value = Math.round((g.minSizeBytes || 0) / 1024);
  document.getElementById('g-min-dur').value = g.minDurationSeconds || 0;
  document.getElementById('g-patterns').value = (g.blockedUrlPatterns || []).join('\n');
  document.getElementById('g-hide-segs').checked = g.hideSegmentsWhenManifestPresent !== false;
  document.getElementById('g-req-video').checked = Boolean(g.requireVideo);
  document.getElementById('g-req-audio').checked = Boolean(g.requireAudio);
  document.getElementById('g-hide-drm').checked = Boolean(g.hideDrm);

  document.getElementById('pref-template').value = prefs.filenameTemplate || '{title}';
  document.getElementById('pref-clean').checked = prefs.cleanTitle !== false;
  document.getElementById('pref-res').value = (prefs.preferredResolutions || []).join(', ');
  document.getElementById('pref-audio').value = (prefs.preferredAudioLanguages || []).join(', ');
  document.getElementById('pref-subs').value = (prefs.preferredSubtitleLanguages || []).join(', ');

  const tbody = document.getElementById('domain-rows');
  tbody.innerHTML = '';
  for (const [pattern, rule] of Object.entries(config.domains || {})) {
    const tr = document.createElement('tr');
    const muted = rule.enabled === false;
    const reqs = [];
    if (Array.isArray(rule.allowedTypes)) reqs.push(rule.allowedTypes.join(', '));
    if (rule.minHeight > 0) reqs.push(`≥${rule.minHeight}p`);
    if (rule.requireVideo) reqs.push('video');
    if (rule.requireAudio) reqs.push('≥1 audio');
    tr.innerHTML = `
      <td><strong>${pattern}</strong></td>
      <td><span class="badge ${muted ? 'drm' : 'mp4'}">${muted ? 'Muted' : 'Active'}</span>${rule.autoDownload ? ' <span class="badge">AUTO</span>' : ''}</td>
      <td>${rule.minSizeBytes !== undefined ? `${Math.round(rule.minSizeBytes / 1024)} KiB` : 'inherit'}</td>
      <td>${rule.minDurationSeconds !== undefined ? `${rule.minDurationSeconds} s` : 'inherit'}</td>
      <td>${reqs.length ? reqs.join(' · ') : 'inherit'}</td>
      <td style="white-space:nowrap;"></td>
    `;
    const edit = document.createElement('button');
    edit.className = 'btn sm secondary';
    edit.style.marginRight = '5px';
    edit.textContent = 'Edit';
    edit.onclick = () => loadDomainRuleIntoForm(pattern, rule, `Editing rule for ${pattern}.`);

    const del = document.createElement('button');
    del.className = 'btn sm danger';
    del.textContent = 'Remove';
    del.onclick = async () => {
      delete config.domains[pattern];
      await persist('Removed domain rule.');
    };
    tr.lastElementChild.append(edit, del);
    tbody.appendChild(tr);
  }
}

async function persist(msg) {
  if (api) {
    await api.runtime.sendMessage({ type: 'saveFilterConfig', filterConfig: config });
  }
  document.getElementById('status').textContent = msg;
  render();
}

document.getElementById('save-global').addEventListener('click', async () => {
  config.global = {
    ...config.global,
    minSizeBytes: Math.max(0, parseInt(document.getElementById('g-min-size').value, 10) || 0) * 1024,
    minDurationSeconds: Math.max(0, parseInt(document.getElementById('g-min-dur').value, 10) || 0),
    blockedUrlPatterns: document.getElementById('g-patterns').value.split('\n').map((s) => s.trim()).filter(Boolean),
    hideSegmentsWhenManifestPresent: document.getElementById('g-hide-segs').checked,
    requireVideo: document.getElementById('g-req-video').checked,
    requireAudio: document.getElementById('g-req-audio').checked,
    hideDrm: document.getElementById('g-hide-drm').checked,
  };
  await persist('Saved global filter defaults.');
});

document.getElementById('save-prefs').addEventListener('click', async () => {
  const splitList = (id) => document.getElementById(id).value.split(',').map((s) => s.trim()).filter(Boolean);
  prefs = {
    filenameTemplate: document.getElementById('pref-template').value.trim() || '{title}',
    cleanTitle: document.getElementById('pref-clean').checked,
    preferredResolutions: splitList('pref-res'),
    preferredAudioLanguages: splitList('pref-audio'),
    preferredSubtitleLanguages: splitList('pref-subs'),
  };
  if (api) {
    await api.runtime.sendMessage({
      type: 'saveSettings',
      settings: {
        filenameTemplate: prefs.filenameTemplate,
        cleanTitle: prefs.cleanTitle,
        preferences: {
          preferredResolutions: prefs.preferredResolutions,
          preferredAudioLanguages: prefs.preferredAudioLanguages,
          preferredSubtitleLanguages: prefs.preferredSubtitleLanguages,
          selectAllPreferredAudio: true,
          selectAllPreferredSubtitles: true,
        },
      },
    });
  }
  document.getElementById('status').textContent = 'Saved filename template & ordered track preferences.';
});

document.getElementById('add-domain').addEventListener('click', async () => {
  const pattern = document.getElementById('d-pattern').value.trim().toLowerCase();
  if (!pattern) return;
  const rule = {
    enabled: document.getElementById('d-enabled').checked,
    requireVideo: document.getElementById('d-req-video').checked,
    requireAudio: document.getElementById('d-req-audio').checked,
    autoDownload: document.getElementById('d-auto-download').checked,
  };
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
  config.domains[pattern] = rule;
  document.getElementById('draft-banner').textContent = '';
  await persist(`Saved rule for ${pattern}.`);
});

if (api) {
  Promise.all([
    api.runtime.sendMessage({ type: 'getFilterConfig' }),
    api.runtime.sendMessage({ type: 'getTabState' }),
  ]).then(([fRes, tRes]) => {
    if (fRes?.ok && fRes.filterConfig) config = fRes.filterConfig;
    if (tRes?.settings) {
      prefs = {
        filenameTemplate: tRes.settings.filenameTemplate || '{title}',
        cleanTitle: tRes.settings.cleanTitle !== false,
        preferredResolutions: tRes.settings.preferences?.preferredResolutions || ['2160p', '1080p', '720p', '480p'],
        preferredAudioLanguages: tRes.settings.preferences?.preferredAudioLanguages || ['deu', 'eng'],
        preferredSubtitleLanguages: tRes.settings.preferences?.preferredSubtitleLanguages || ['deu', 'eng'],
      };
    }
    render();
    applyQueryPrefill();
  });
} else {
  render();
  applyQueryPrefill();
}
