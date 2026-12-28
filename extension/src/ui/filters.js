// Per-domain filter rule editor (live + demo mode).
import { DEFAULT_GLOBAL_FILTER } from '../domain/filters.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_CONFIG = {
  global: { ...DEFAULT_GLOBAL_FILTER },
  domains: {
    '*.example.org': { enabled: true, minSizeBytes: 524288, minDurationSeconds: 15, allowedTypes: ['hls', 'dash', 'subtitle'] },
    'news.clip-site.example': { enabled: true, minSizeBytes: 2097152, minDurationSeconds: 60 },
    'ads.tracker.example': { enabled: false },
  },
};

let config = structuredClone(DEMO_CONFIG);

function render() {
  const g = config.global;
  document.getElementById('g-min-size').value = Math.round((g.minSizeBytes || 0) / 1024);
  document.getElementById('g-min-dur').value = g.minDurationSeconds || 0;
  document.getElementById('g-patterns').value = (g.blockedUrlPatterns || []).join('\n');
  document.getElementById('g-hide-segs').checked = g.hideSegmentsWhenManifestPresent !== false;
  document.getElementById('g-hide-drm').checked = Boolean(g.hideDrm);

  const tbody = document.getElementById('domain-rows');
  tbody.innerHTML = '';
  for (const [pattern, rule] of Object.entries(config.domains || {})) {
    const tr = document.createElement('tr');
    const muted = rule.enabled === false;
    tr.innerHTML = `
      <td><strong>${pattern}</strong></td>
      <td><span class="badge ${muted ? 'drm' : 'mp4'}">${muted ? 'Muted' : 'Active'}</span></td>
      <td>${rule.minSizeBytes !== undefined ? `${Math.round(rule.minSizeBytes / 1024)} KiB` : 'inherit'}</td>
      <td>${rule.minDurationSeconds !== undefined ? `${rule.minDurationSeconds} s` : 'inherit'}</td>
      <td>${Array.isArray(rule.allowedTypes) ? rule.allowedTypes.join(', ') : 'inherit'}</td>
      <td></td>
    `;
    const del = document.createElement('button');
    del.className = 'btn sm danger';
    del.textContent = 'Remove';
    del.onclick = async () => {
      delete config.domains[pattern];
      await persist('Removed domain rule.');
    };
    tr.lastElementChild.appendChild(del);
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
    hideDrm: document.getElementById('g-hide-drm').checked,
  };
  await persist('Saved global filter defaults.');
});

document.getElementById('add-domain').addEventListener('click', async () => {
  const pattern = document.getElementById('d-pattern').value.trim().toLowerCase();
  if (!pattern) return;
  const rule = { enabled: document.getElementById('d-enabled').checked };
  const sz = document.getElementById('d-min-size').value.trim();
  const dur = document.getElementById('d-min-dur').value.trim();
  if (sz !== '') rule.minSizeBytes = Math.max(0, parseInt(sz, 10) || 0) * 1024;
  if (dur !== '') rule.minDurationSeconds = Math.max(0, parseInt(dur, 10) || 0);
  config.domains[pattern] = rule;
  document.getElementById('d-pattern').value = '';
  await persist(`Saved rule for ${pattern}.`);
});

if (api) {
  api.runtime.sendMessage({ type: 'getFilterConfig' }).then((res) => {
    if (res?.ok && res.filterConfig) config = res.filterConfig;
    render();
  });
} else {
  render();
}
