// Full track picker and concurrent download queue manager (live + demo mode).
import { LANGUAGES, normalizeIso639, formatLanguageOption } from '../domain/languages.js';
import {
  normalizeSegmentBars,
  appendSpeedSample,
  buildSparklineGeometry,
  computeDashboardMetrics,
} from '../domain/progress.js';
import { DEFAULT_PREFERENCES, pickPreferredVariant, pickPreferredTracks } from '../domain/preferences.js';
import {
  evaluateCompanionStatus,
  detectShellProfile,
  buildCompanionCommands,
  buildComponentInstallCommands,
  formatConcurrencyBadge,
  resolveHosterFavicon,
} from '../domain/protocol.js';
import { BUILTIN_TEMPLATE_PRESETS, resolvePresetById, applyMediaPreset } from '../domain/templates.js';
import {
  BUILTIN_JSONLD_PLUGIN_META,
  BUILTIN_PLUGINS,
  DEFAULT_CATALOG_PREFERENCES,
  findMatchingPlugins,
  normalizeCatalog,
  normalizeCatalogPreferences,
  pickPreferredEpisodeChoice,
  preselectCatalogEpisodes,
  sanitizeUserPlugins,
  sanitizeCatalogPreferencesMap,
} from '../domain/plugins.js';
import { runPluginDiscover, runPluginResolve } from './plugin-runner.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_DATA = {
  suggestedFilename: 'Alpine Winter Documentary',
  companion: { ok: true, version: '0.1.0', protocolVersion: 7, ffmpeg: true, ytdlp: true },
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
      speedHistory: [4_200_000, 9_800_000, 14_100_000, 16_500_000, 18_100_000, 17_600_000, 19_200_000, 18_800_000, 17_900_000, 18_400_000],
      etaSeconds: 9,
      host: 'cdn1.example.org',
      hosterHost: 'streamhub.example.org',
      pageHost: 'media.example.org',
      mediaInfo: { width: 1920, height: 1080, vcodec: 'hevc', acodec: 'eac3', channels: '5.1', bitrateKbps: 4800 },
      requestedConnections: 100,
      effectiveConnections: 4,
      autoAdjusted: true,
      adjustReason: 'Bandwidth saturated at 4 concurrent segments (18.4 MiB/s plateau) (requested 100)',
    },
    {
      id: 'job_a3',
      filename: 'Northern Lights - S02E03',
      container: 'mkv',
      state: 'paused',
      bytesDownloaded: 128_000_000,
      totalBytes: 310_000_000,
      segmentsDone: 58,
      segmentsTotal: 140,
      segmentStates: [
        { start: 0.0, span: 0.25, done: 1.0, state: 'done' },
        { start: 0.25, span: 0.25, done: 0.65, state: 'paused' },
        { start: 0.5, span: 0.25, done: 0.0, state: 'pending' },
        { start: 0.75, span: 0.25, done: 0.0, state: 'pending' },
      ],
      speedBps: 0,
      speedHistory: [6_400_000, 11_200_000, 12_500_000, 11_800_000, 10_900_000, 0],
      host: 'edge4.archive.example.net',
      hosterHost: 'archive.example.net',
      mediaInfo: { width: 1920, height: 1080, vcodec: 'h264', acodec: 'aac', channels: '2.0', bitrateKbps: 3100 },
      requestedConnections: 'auto',
      effectiveConnections: 4,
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
      speedHistory: [5_100_000, 11_400_000, 15_200_000, 16_000_000, 14_800_000, 13_900_000, 14_100_000],
      host: 'cdn2.example.org',
      hosterHost: 'talks.example.org',
      outputPath: '/home/user/Downloads/StreamCatch/Rust Async Deep Dive.mp4',
    },
  ],
  catalog: {
    plugin: { id: 'example-catalog', name: 'Example Media Catalog', version: '1.0.0', builtin: false },
    data: normalizeCatalog({
      kind: 'series',
      title: 'Northern Lights',
      year: 2024,
      seasons: [
        {
          season: 1,
          title: 'Season 1',
          episodes: [
            {
              id: 's1e1',
              season: 1,
              episode: 1,
              title: 'First Light',
              durationSeconds: 2680,
              url: 'https://video.example.org/watch/northern-lights/s1e1',
              languages: ['deu', 'eng'],
              resolutions: ['1080p', '720p'],
              hosters: [
                { id: 'h1', name: 'StreamHub HLS', host: 'streamhub.example.org', url: 'https://streamhub.example.org/nl/s1e1-de.m3u8', streamType: 'hls', language: 'deu', resolution: '1080p' },
                { id: 'h2', name: 'ArchiveCDN', host: 'archive.example.net', url: 'https://archive.example.net/nl/s1e1-en.m3u8', streamType: 'hls', language: 'eng', resolution: '1080p' },
                { id: 'h3', name: 'Mirror MP4', host: 'mirror.example.org', url: 'https://mirror.example.org/nl/s1e1-720.mp4', streamType: 'progressive', language: 'deu', resolution: '720p' },
              ],
            },
            {
              id: 's1e2',
              season: 1,
              episode: 2,
              title: 'Polar Night',
              durationSeconds: 2810,
              url: 'https://video.example.org/watch/northern-lights/s1e2',
              languages: ['deu', 'eng'],
              resolutions: ['1080p', '720p'],
              hosters: [
                { id: 'h1', name: 'StreamHub HLS', host: 'streamhub.example.org', url: 'https://streamhub.example.org/nl/s1e2-de.m3u8', streamType: 'hls', language: 'deu', resolution: '1080p' },
                { id: 'h2', name: 'ArchiveCDN', host: 'archive.example.net', url: 'https://archive.example.net/nl/s1e2-en.m3u8', streamType: 'hls', language: 'eng', resolution: '1080p' },
              ],
            },
            {
              id: 's1e3',
              season: 1,
              episode: 3,
              title: 'Magnetic Horizon',
              durationSeconds: 2740,
              url: 'https://video.example.org/watch/northern-lights/s1e3',
              languages: ['deu', 'eng'],
              resolutions: ['1080p', '720p'],
              hosters: [
                { id: 'h2', name: 'ArchiveCDN', host: 'archive.example.net', url: 'https://archive.example.net/nl/s1e3-de-1080.m3u8', streamType: 'hls', language: 'deu', resolution: '1080p' },
                { id: 'h1', name: 'StreamHub HLS', host: 'streamhub.example.org', url: 'https://streamhub.example.org/nl/s1e3-de-720.m3u8', streamType: 'hls', language: 'deu', resolution: '720p' },
                { id: 'h3', name: 'ArchiveCDN', host: 'archive.example.net', url: 'https://archive.example.net/nl/s1e3-en-1080.m3u8', streamType: 'hls', language: 'eng', resolution: '1080p' },
              ],
            },
          ],
        },
        {
          season: 2,
          title: 'Season 2',
          episodes: [
            {
              id: 's2e1',
              season: 2,
              episode: 1,
              title: 'Solstice',
              durationSeconds: 2910,
              url: 'https://video.example.org/watch/northern-lights/s2e1',
              languages: ['deu', 'eng'],
              resolutions: ['2160p', '1080p'],
              hosters: [
                { id: 'h1', name: 'StreamHub HLS', host: 'streamhub.example.org', url: 'https://streamhub.example.org/nl/s2e1-4k.m3u8', streamType: 'hls', language: 'deu', resolution: '2160p' },
                { id: 'h2', name: 'ArchiveCDN', host: 'archive.example.net', url: 'https://archive.example.net/nl/s2e1-en.m3u8', streamType: 'hls', language: 'eng', resolution: '1080p' },
              ],
            },
            {
              id: 's2e2',
              season: 2,
              episode: 2,
              title: 'Equinox',
              durationSeconds: 2850,
              url: 'https://video.example.org/watch/northern-lights/s2e2',
              languages: ['deu', 'eng'],
              resolutions: ['2160p', '1080p'],
              hosters: [
                { id: 'h1', name: 'StreamHub HLS', host: 'streamhub.example.org', url: 'https://streamhub.example.org/nl/s2e2-4k.m3u8', streamType: 'hls', language: 'deu', resolution: '2160p' },
              ],
            },
          ],
        },
      ],
    }),
  },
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

// Site Plugin Catalog state
let installedPlugins = [];
let enableBuiltinJsonLd = true;
let catalogPreferencesMap = {};
let activeCatalog = null;
let activeCatalogPlugin = null;
let activeCatalogDoc = null;
let activeCatalogSeason = 'all';
let catalogPrefsExpanded = true;
const catalogSelectedIds = new Set();
const catalogChoiceMap = new Map(); // ep.id -> { language, hosterId, resolution, matchedTier, matchedRuleIndex, reason }
const catalogStatusMap = new Map(); // ep.id -> { kind, text }

const CRITERION_LABELS = {
  language: 'Language',
  resolution: 'Quality',
  hoster: 'Hoster',
};

function getActiveCatalogServiceId() {
  return activeCatalogPlugin?.id || getSelectedCatalogPlugin()?.id || BUILTIN_JSONLD_PLUGIN_META.id;
}

function getActiveCatalogServicePrefs() {
  const sid = getActiveCatalogServiceId();
  const saved = catalogPreferencesMap[sid];
  if (saved) return normalizeCatalogPreferences(saved);
  return normalizeCatalogPreferences({
    ...DEFAULT_CATALOG_PREFERENCES,
    preferredLanguages: userPreferences.preferredAudioLanguages || DEFAULT_CATALOG_PREFERENCES.preferredLanguages,
    preferredResolutions: userPreferences.preferredResolutions || DEFAULT_CATALOG_PREFERENCES.preferredResolutions,
  });
}

async function persistActiveCatalogServicePrefs(nextPrefs) {
  const sid = getActiveCatalogServiceId();
  const norm = normalizeCatalogPreferences(nextPrefs);
  catalogPreferencesMap[sid] = norm;
  if (api) {
    await api.runtime.sendMessage({ type: 'saveCatalogPreferences', serviceId: sid, preferences: norm });
  }
  return norm;
}

function createCatalogHosterFaviconEl(hoster) {
  if (!hoster) return null;
  const meta = (typeof hoster === 'string')
    ? (activeCatalog?.allHosterMeta?.[hoster] || { name: hoster, host: hoster.toLowerCase().replace(/\s+/g, '') })
    : hoster;
  const el = createHosterFaviconEl({
    hosterHost: meta.host || '',
    sourceUrl: meta.url || '',
    faviconUrl: meta.faviconUrl || '',
    host: meta.host || meta.name || '',
  });
  if (meta.name) {
    el.title = meta.host ? `${meta.name} (${meta.host})` : meta.name;
  }
  return el;
}

function applyServicePrefsToEpisodes(episodes, { selectMode = 'keep' } = {}) {
  const prefs = getActiveCatalogServicePrefs();
  const { selectedIds, picks, exactCount, fallbackCount } = preselectCatalogEpisodes(episodes, prefs, {
    includeFallbacks: selectMode !== 'exact',
  });
  for (const ep of episodes) {
    const p = picks[ep.id];
    if (!p) continue;
    catalogChoiceMap.set(ep.id, {
      language: p.language,
      hosterId: p.hoster?.id || '',
      resolution: p.resolution,
      matchedTier: p.matchedTier,
      matchedRuleIndex: p.matchedRuleIndex,
      reason: p.reason,
    });
  }
  if (selectMode === 'all' || selectMode === 'exact') {
    for (const ep of episodes) catalogSelectedIds.delete(ep.id);
    for (const id of selectedIds) catalogSelectedIds.add(id);
  }
  return { selectedIds, exactCount, fallbackCount };
}

function renderCatalogPrefsPanel() {
  const box = document.getElementById('cat-prefs-box');
  if (!box) return;
  if (!activeCatalog || activeCatalog.totalEpisodes === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');

  const nameEl = document.getElementById('cat-prefs-service-name');
  if (nameEl) nameEl.textContent = activeCatalogPlugin?.name || 'Catalog Service';

  const body = document.getElementById('cat-prefs-body');
  const toggleBtn = document.getElementById('cat-prefs-toggle-btn');
  if (body) body.classList.toggle('hidden', !catalogPrefsExpanded);
  if (toggleBtn) toggleBtn.textContent = catalogPrefsExpanded ? 'Hide rules' : 'Show rules';

  const prefs = getActiveCatalogServicePrefs();

  const prioBox = document.getElementById('cat-prio-chips');
  if (prioBox) {
    prioBox.innerHTML = '';
    prefs.priorityOrder.forEach((crit, idx) => {
      const pill = document.createElement('span');
      pill.className = 'chip-pill';
      const num = document.createElement('span');
      num.className = 'chip-num';
      num.textContent = `${idx + 1}.`;
      pill.append(num, document.createTextNode(CRITERION_LABELS[crit] || crit));
      if (idx > 0) {
        const left = document.createElement('button');
        left.type = 'button';
        left.className = 'chip-act';
        left.textContent = '←';
        left.title = 'Increase priority';
        left.onclick = async () => {
          const nextOrder = [...prefs.priorityOrder];
          [nextOrder[idx - 1], nextOrder[idx]] = [nextOrder[idx], nextOrder[idx - 1]];
          await persistActiveCatalogServicePrefs({ ...prefs, priorityOrder: nextOrder });
          applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
          renderCatalogView();
        };
        pill.appendChild(left);
      }
      if (idx < prefs.priorityOrder.length - 1) {
        const right = document.createElement('button');
        right.type = 'button';
        right.className = 'chip-act';
        right.textContent = '→';
        right.title = 'Lower priority';
        right.onclick = async () => {
          const nextOrder = [...prefs.priorityOrder];
          [nextOrder[idx], nextOrder[idx + 1]] = [nextOrder[idx + 1], nextOrder[idx]];
          await persistActiveCatalogServicePrefs({ ...prefs, priorityOrder: nextOrder });
          applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
          renderCatalogView();
        };
        pill.appendChild(right);
      }
      prioBox.appendChild(pill);
    });
  }
  const prioHint = document.getElementById('cat-prio-hint');
  if (prioHint) {
    const qIdx = prefs.priorityOrder.indexOf('resolution');
    const hIdx = prefs.priorityOrder.indexOf('hoster');
    prioHint.textContent = qIdx < hIdx
      ? 'Quality wins over hoster (e.g. Hoster B 1080p beats Hoster A 720p)'
      : 'Hoster wins over quality (e.g. Hoster A 720p beats Hoster B 1080p)';
  }

  const renderOrderedChips = ({ listId, addId, values, options, formatChip, formatOpt, addLabel, withFavicon = false, onSave }) => {
    const listEl = document.getElementById(listId);
    const addSel = document.getElementById(addId);
    if (listEl) {
      listEl.innerHTML = '';
      if (values.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'muted';
        empty.style.fontSize = '11px';
        empty.textContent = 'Any (no preference)';
        listEl.appendChild(empty);
      } else {
        values.forEach((val, idx) => {
          const pill = document.createElement('span');
          pill.className = 'chip-pill';
          const num = document.createElement('span');
          num.className = 'chip-num';
          num.textContent = `${idx + 1}.`;
          pill.appendChild(num);
          if (withFavicon) {
            const fav = createCatalogHosterFaviconEl(val);
            if (fav) pill.appendChild(fav);
          }
          pill.appendChild(document.createTextNode(formatChip(val)));
          if (idx > 0) {
            const l = document.createElement('button');
            l.type = 'button';
            l.className = 'chip-act';
            l.textContent = '←';
            l.onclick = () => {
              const next = [...values];
              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
              onSave(next);
            };
            pill.appendChild(l);
          }
          if (idx < values.length - 1) {
            const r = document.createElement('button');
            r.type = 'button';
            r.className = 'chip-act';
            r.textContent = '→';
            r.onclick = () => {
              const next = [...values];
              [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
              onSave(next);
            };
            pill.appendChild(r);
          }
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.className = 'chip-act chip-rm';
          rm.textContent = '×';
          rm.onclick = () => onSave(values.filter((_, i) => i !== idx));
          pill.appendChild(rm);
          listEl.appendChild(pill);
        });
      }
    }
    if (addSel) {
      addSel.innerHTML = `<option value="">${addLabel}</option>`;
      for (const opt of options) {
        if (values.includes(opt)) continue;
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = formatOpt(opt);
        addSel.appendChild(o);
      }
      addSel.onchange = () => {
        const v = addSel.value;
        if (!v) return;
        addSel.value = '';
        onSave([...values, v]);
      };
    }
  };

  const langChoices = [...new Set([...(activeCatalog.allLanguages || []), ...LANGUAGES.map((l) => l.code)])];
  const resChoices = [...new Set([...(activeCatalog.allResolutions || []), '2160p', '1080p', '720p', '480p', '360p'])];
  const hosterChoices = [...new Set([...(activeCatalog.allHosters || []), ...prefs.preferredHosters])];

  renderOrderedChips({
    listId: 'cat-pref-langs',
    addId: 'cat-pref-lang-add',
    values: prefs.preferredLanguages,
    options: langChoices,
    addLabel: '+ Add language…',
    formatChip: (c) => {
      const l = LANGUAGES.find((x) => x.code === c);
      return l ? `${l.flag} ${l.code.toUpperCase()}` : c.toUpperCase();
    },
    formatOpt: (c) => {
      const l = LANGUAGES.find((x) => x.code === c);
      return l ? `${l.flag} ${l.code.toUpperCase()} — ${l.name}` : c.toUpperCase();
    },
    onSave: async (next) => {
      await persistActiveCatalogServicePrefs({ ...prefs, preferredLanguages: next });
      applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
      renderCatalogView();
    },
  });

  renderOrderedChips({
    listId: 'cat-pref-res',
    addId: 'cat-pref-res-add',
    values: prefs.preferredResolutions,
    options: resChoices,
    addLabel: '+ Add quality…',
    formatChip: (r) => r,
    formatOpt: (r) => r,
    onSave: async (next) => {
      await persistActiveCatalogServicePrefs({ ...prefs, preferredResolutions: next });
      applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
      renderCatalogView();
    },
  });

  renderOrderedChips({
    listId: 'cat-pref-hosters',
    addId: 'cat-pref-hoster-add',
    values: prefs.preferredHosters,
    options: hosterChoices,
    addLabel: '+ Add hoster…',
    withFavicon: true,
    formatChip: (h) => h,
    formatOpt: (h) => h,
    onSave: async (next) => {
      await persistActiveCatalogServicePrefs({ ...prefs, preferredHosters: next });
      applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
      renderCatalogView();
    },
  });

  const fillComboSel = (id, placeholder, list, fmt = (v) => v) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = `<option value="">${placeholder}</option>`;
    for (const item of list) {
      const o = document.createElement('option');
      o.value = item;
      o.textContent = fmt(item);
      if (item === prev) o.selected = true;
      el.appendChild(o);
    }
  };
  fillComboSel('cat-combo-lang', 'Any lang', activeCatalog.allLanguages?.length ? activeCatalog.allLanguages : ['deu', 'eng'], (c) => {
    const l = LANGUAGES.find((x) => x.code === c);
    return l ? `${l.flag} ${l.code.toUpperCase()}` : c.toUpperCase();
  });
  fillComboSel('cat-combo-res', 'Any quality', resChoices);
  fillComboSel('cat-combo-hoster', 'Any hoster', hosterChoices);

  const comboListEl = document.getElementById('cat-combo-list');
  if (comboListEl) {
    comboListEl.innerHTML = '';
    if (prefs.comboRules.length === 0) {
      const m = document.createElement('span');
      m.className = 'muted';
      m.style.fontSize = '11px';
      m.textContent = 'No explicit combo rules — using decision priority order above.';
      comboListEl.appendChild(m);
    } else {
      prefs.comboRules.forEach((rule, idx) => {
        const pill = document.createElement('span');
        pill.className = 'chip-pill';
        const num = document.createElement('span');
        num.className = 'chip-num';
        num.textContent = `#${idx + 1}`;
        pill.appendChild(num);
        if (rule.hoster) {
          const fav = createCatalogHosterFaviconEl(rule.hoster);
          if (fav) pill.appendChild(fav);
        }
        const parts = [];
        if (rule.language) {
          const l = LANGUAGES.find((x) => x.code === rule.language);
          parts.push(l ? `${l.flag} ${l.code.toUpperCase()}` : rule.language.toUpperCase());
        }
        if (rule.resolution) parts.push(rule.resolution);
        if (rule.hoster) parts.push(rule.hoster);
        pill.appendChild(document.createTextNode(parts.join(' · ')));

        if (idx > 0) {
          const up = document.createElement('button');
          up.type = 'button';
          up.className = 'chip-act';
          up.textContent = '←';
          up.title = 'Move rule earlier';
          up.onclick = async () => {
            const next = [...prefs.comboRules];
            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
            await persistActiveCatalogServicePrefs({ ...prefs, comboRules: next });
            applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
            renderCatalogView();
          };
          pill.appendChild(up);
        }
        if (idx < prefs.comboRules.length - 1) {
          const dn = document.createElement('button');
          dn.type = 'button';
          dn.className = 'chip-act';
          dn.textContent = '→';
          dn.title = 'Move rule later';
          dn.onclick = async () => {
            const next = [...prefs.comboRules];
            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
            await persistActiveCatalogServicePrefs({ ...prefs, comboRules: next });
            applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
            renderCatalogView();
          };
          pill.appendChild(dn);
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'chip-act chip-rm';
        rm.textContent = '×';
        rm.onclick = async () => {
          const next = prefs.comboRules.filter((_, i) => i !== idx);
          await persistActiveCatalogServicePrefs({ ...prefs, comboRules: next });
          applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
          renderCatalogView();
        };
        pill.appendChild(rm);
        comboListEl.appendChild(pill);
      });
    }
  }
}

function fmtDurationShort(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

function getAllCatalogEpisodes(cat = activeCatalog) {
  if (!cat?.seasons) return [];
  return cat.seasons.flatMap((s) => s.episodes || []);
}

function getVisibleCatalogEpisodes() {
  if (!activeCatalog?.seasons) return [];
  if (activeCatalogSeason === 'all') return getAllCatalogEpisodes();
  const sNum = Number(activeCatalogSeason);
  const found = activeCatalog.seasons.find((s) => s.season === sNum);
  return found ? found.episodes : [];
}

function populateCatalogPluginDropdown(tabUrl = '') {
  const sel = document.getElementById('cat-plugin-select');
  if (!sel) return;
  const prevVal = sel.value;
  sel.innerHTML = '';
  const matched = findMatchingPlugins(tabUrl, installedPlugins, { includeBuiltin: enableBuiltinJsonLd });
  const matchedIds = new Set(matched.map((p) => p.id));
  const others = installedPlugins.filter((p) => p.enabled !== false && !matchedIds.has(p.id));
  const ordered = [...matched, ...others];

  if (ordered.length === 0) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = 'No plugins installed — click Manage plugins…';
    sel.appendChild(o);
    return;
  }

  for (const p of ordered) {
    const o = document.createElement('option');
    o.value = p.id;
    const tag = matchedIds.has(p.id) ? (p.builtin ? 'Built-in' : '★ Match') : 'Manual';
    o.textContent = `[${tag}] ${p.name}`;
    sel.appendChild(o);
  }
  if (prevVal && ordered.some((p) => p.id === prevVal)) {
    sel.value = prevVal;
  } else if (matched.length > 0) {
    sel.value = matched[0].id;
  }
}

function getSelectedCatalogPlugin() {
  const id = document.getElementById('cat-plugin-select')?.value || '';
  if (!id) return null;
  const builtin = BUILTIN_PLUGINS.find((b) => b.id === id);
  if (builtin) return { ...builtin };
  return installedPlugins.find((p) => p.id === id) || null;
}

function updateCatalogSelectionCounter() {
  const cnt = document.getElementById('cat-sel-count');
  const btn = document.getElementById('cat-download-btn');
  if (cnt) cnt.textContent = String(catalogSelectedIds.size);
  if (btn) btn.disabled = catalogSelectedIds.size === 0;
}

function renderCatalogView() {
  const cntBadge = document.getElementById('catalog-count');
  const header = document.getElementById('cat-header');
  const controls = document.getElementById('cat-controls');
  const seasonsEl = document.getElementById('cat-seasons');
  const listEl = document.getElementById('cat-episodes');
  if (!listEl) return;

  const totalEps = activeCatalog?.totalEpisodes || 0;
  if (cntBadge) cntBadge.textContent = String(totalEps);

  renderCatalogPrefsPanel();

  if (!activeCatalog || totalEps === 0) {
    header?.classList.add('hidden');
    controls?.classList.add('hidden');
    listEl.innerHTML = '<div class="muted">No catalog items found yet. Select a plugin above and click <strong>Scan page</strong>, or add a custom JS plugin via <strong>Manage plugins…</strong>.</div>';
    updateCatalogSelectionCounter();
    return;
  }

  if (header) {
    header.classList.remove('hidden');
    header.innerHTML = '';
    if (activeCatalog.posterUrl) {
      const img = document.createElement('img');
      img.className = 'cat-poster';
      img.src = activeCatalog.posterUrl;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        const fb = document.createElement('div');
        fb.className = 'cat-poster-fallback';
        fb.textContent = (activeCatalog.title || '?')[0].toUpperCase();
        img.replaceWith(fb);
      };
      header.appendChild(img);
    } else {
      const fb = document.createElement('div');
      fb.className = 'cat-poster-fallback';
      fb.textContent = (activeCatalog.title || '?')[0].toUpperCase();
      header.appendChild(fb);
    }
    const info = document.createElement('div');
    info.className = 'cat-header-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'cat-header-title';
    titleEl.textContent = `${activeCatalog.title}${activeCatalog.year ? ` (${activeCatalog.year})` : ''}`;
    const metaEl = document.createElement('div');
    metaEl.className = 'muted';
    const parts = [
      activeCatalog.kind.toUpperCase(),
      `${activeCatalog.seasons.length} season${activeCatalog.seasons.length === 1 ? '' : 's'}`,
      `${totalEps} item${totalEps === 1 ? '' : 's'}`,
    ];
    if (activeCatalogPlugin?.name) parts.push(`via ${activeCatalogPlugin.name}`);
    metaEl.textContent = parts.join(' · ');
    info.append(titleEl, metaEl);
    header.appendChild(info);
  }

  if (controls && seasonsEl) {
    controls.classList.remove('hidden');
    seasonsEl.innerHTML = '';
    if (activeCatalog.seasons.length > 1) {
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = `season-pill${activeCatalogSeason === 'all' ? ' active' : ''}`;
      allBtn.textContent = `All (${totalEps})`;
      allBtn.onclick = () => { activeCatalogSeason = 'all'; renderCatalogView(); };
      seasonsEl.appendChild(allBtn);
    }
    for (const s of activeCatalog.seasons) {
      const sb = document.createElement('button');
      sb.type = 'button';
      const isAct = activeCatalogSeason !== 'all' && Number(activeCatalogSeason) === s.season;
      sb.className = `season-pill${isAct || (activeCatalog.seasons.length === 1) ? ' active' : ''}`;
      sb.textContent = `${s.title} (${s.episodes.length})`;
      sb.onclick = () => { activeCatalogSeason = String(s.season); renderCatalogView(); };
      seasonsEl.appendChild(sb);
    }

    const fillBulk = (selId, label, items, fmt = (v) => v) => {
      const el = document.getElementById(selId);
      if (!el) return;
      el.innerHTML = `<option value="">${label}</option>`;
      for (const v of items) {
        const o = document.createElement('option');
        o.value = v;
        o.textContent = fmt(v);
        el.appendChild(o);
      }
      el.classList.toggle('hidden', items.length === 0);
    };
    fillBulk('cat-bulk-lang', 'Bulk language…', activeCatalog.allLanguages || [], (code) => {
      const l = LANGUAGES.find((x) => x.code === code);
      return l ? `${l.flag} ${l.code.toUpperCase()} — ${l.name}` : code.toUpperCase();
    });
    fillBulk('cat-bulk-hoster', 'Bulk hoster…', activeCatalog.allHosters || []);
    fillBulk('cat-bulk-res', 'Bulk resolution…', activeCatalog.allResolutions || []);
  }

  const visible = getVisibleCatalogEpisodes();
  const servicePrefs = getActiveCatalogServicePrefs();
  listEl.innerHTML = '';
  for (const ep of visible) {
    const pick = pickPreferredEpisodeChoice(ep, servicePrefs);
    if (!catalogChoiceMap.has(ep.id)) {
      catalogChoiceMap.set(ep.id, {
        language: pick.language,
        hosterId: pick.hoster?.id || '',
        resolution: pick.resolution,
        matchedTier: pick.matchedTier,
        matchedRuleIndex: pick.matchedRuleIndex,
        reason: pick.reason,
      });
    }
    const choice = catalogChoiceMap.get(ep.id);

    const row = document.createElement('div');
    row.className = 'cat-ep-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = catalogSelectedIds.has(ep.id);
    cb.onchange = () => {
      if (cb.checked) catalogSelectedIds.add(ep.id);
      else catalogSelectedIds.delete(ep.id);
      updateCatalogSelectionCounter();
    };
    row.appendChild(cb);

    if (ep.code) {
      const codeEl = document.createElement('span');
      codeEl.className = 'cat-ep-code';
      codeEl.textContent = ep.code;
      row.appendChild(codeEl);
    }

    const main = document.createElement('div');
    main.className = 'cat-ep-main';
    const t = document.createElement('div');
    t.className = 'cat-ep-title';
    t.textContent = ep.title;
    t.title = ep.title;
    const sub = document.createElement('div');
    sub.className = 'cat-ep-sub';
    const dur = fmtDurationShort(ep.durationSeconds);
    const hCount = ep.hosters?.length || 0;
    const langFlags = (ep.languages || []).map((c) => LANGUAGES.find((x) => x.code === c)?.flag || c.toUpperCase()).join(' ');
    sub.textContent = [dur, `${hCount} source${hCount === 1 ? '' : 's'}`, langFlags].filter(Boolean).join(' · ');
    if (ep.languages?.length) {
      sub.title = `Available languages: ${ep.languages.map((c) => {
        const l = LANGUAGES.find((x) => x.code === c);
        return l ? `${l.flag} ${l.name}` : c.toUpperCase();
      }).join(', ')}`;
    }
    main.append(t, sub);
    row.appendChild(main);

    const selects = document.createElement('div');
    selects.className = 'cat-ep-selects';

    if (ep.languages?.length > 0) {
      const lSel = document.createElement('select');
      lSel.title = 'Language';
      for (const code of ep.languages) {
        const o = document.createElement('option');
        o.value = code;
        const langObj = LANGUAGES.find((x) => x.code === code);
        o.textContent = langObj ? `${langObj.flag} ${langObj.code.toUpperCase()}` : code.toUpperCase();
        if (code === choice.language) o.selected = true;
        lSel.appendChild(o);
      }
      lSel.onchange = () => {
        choice.language = lSel.value;
        const matchingHoster = pick.orderedHosters.find((h) => h.language === choice.language);
        if (matchingHoster) {
          choice.hosterId = matchingHoster.id;
          if (matchingHoster.resolution) choice.resolution = matchingHoster.resolution;
          renderCatalogView();
        }
      };
      selects.appendChild(lSel);
    }

    if (pick.orderedHosters.length > 0) {
      const hWrap = document.createElement('span');
      hWrap.className = 'cat-hoster-wrap';
      const curHoster = pick.orderedHosters.find((h) => h.id === choice.hosterId) || pick.orderedHosters[0];
      const favEl = createCatalogHosterFaviconEl(curHoster);
      if (favEl) hWrap.appendChild(favEl);

      const hSel = document.createElement('select');
      hSel.title = choice.reason || 'Hoster / Source (ordered by service preferences)';
      for (const h of pick.orderedHosters) {
        const o = document.createElement('option');
        o.value = h.id;
        const extra = [h.language?.toUpperCase(), h.resolution].filter(Boolean).join(' ');
        o.textContent = extra ? `${h.name} (${extra})` : h.name;
        if (h.id === choice.hosterId) o.selected = true;
        hSel.appendChild(o);
      }
      hSel.onchange = () => {
        choice.hosterId = hSel.value;
        const selH = pick.orderedHosters.find((h) => h.id === choice.hosterId);
        if (selH?.language) choice.language = selH.language;
        if (selH?.resolution) choice.resolution = selH.resolution;
        choice.matchedTier = 'manual';
        choice.reason = 'Manually selected source';
        renderCatalogView();
      };
      hWrap.appendChild(hSel);
      selects.appendChild(hWrap);
    }

    if (ep.resolutions?.length > 0) {
      const rSel = document.createElement('select');
      rSel.title = 'Resolution';
      for (const r of ep.resolutions) {
        const o = document.createElement('option');
        o.value = r;
        o.textContent = r;
        if (r === choice.resolution) o.selected = true;
        rSel.appendChild(o);
      }
      rSel.onchange = () => {
        choice.resolution = rSel.value;
      };
      selects.appendChild(rSel);
    }
    row.appendChild(selects);

    if (choice.matchedTier === 'fallback') {
      const fb = document.createElement('span');
      fb.className = 'cat-fallback-badge';
      fb.textContent = choice.matchedRuleIndex >= 0 ? `FALLBACK #${choice.matchedRuleIndex + 1}` : 'FALLBACK';
      fb.title = choice.reason || 'Fallback source selected based on preference priority order';
      row.appendChild(fb);
    }

    const st = catalogStatusMap.get(ep.id);
    if (st) {
      const sb = document.createElement('span');
      sb.className = `badge ${st.kind === 'done' ? 'mp4' : st.kind === 'error' ? 'drm' : st.kind === 'working' ? 'paused' : ''}`;
      sb.textContent = st.text;
      if (st.title) sb.title = st.title;
      row.appendChild(sb);
    }
    listEl.appendChild(row);
  }
  updateCatalogSelectionCounter();
}

async function scanCatalogPage() {
  const statusEl = document.getElementById('cat-status');
  const plugin = getSelectedCatalogPlugin();
  if (!plugin) {
    if (statusEl) statusEl.textContent = 'Select or install a site plugin first.';
    return;
  }
  if (!api) {
    activeCatalogPlugin = DEMO_DATA.catalog.plugin;
    activeCatalog = DEMO_DATA.catalog.data;
    activeCatalogSeason = 'all';
    catalogSelectedIds.clear();
    for (const ep of getAllCatalogEpisodes().slice(0, 3)) catalogSelectedIds.add(ep.id);
    catalogStatusMap.clear();
    catalogStatusMap.set('s1e1', { kind: 'done', text: 'QUEUED' });
    renderCatalogView();
    if (statusEl) statusEl.textContent = `Demo scan complete: ${activeCatalog.totalEpisodes} episodes found.`;
    return;
  }

  const tabId = lastTabState?.tab?.id;
  if (statusEl) statusEl.textContent = `Scanning page with ${plugin.name}…`;
  const docRes = await api.runtime.sendMessage({ type: 'getTabDocument', tabId });
  if (!docRes?.ok) {
    if (statusEl) statusEl.textContent = `Could not inspect tab: ${docRes?.error || 'unknown error'}`;
    return;
  }
  activeCatalogDoc = docRes;
  const fetchRpc = (url, options) => api.runtime.sendMessage({ type: 'pluginFetch', url, options });
  const run = await runPluginDiscover(plugin, docRes, fetchRpc);
  if (!run.ok) {
    if (statusEl) statusEl.textContent = `Plugin error: ${run.error}`;
    return;
  }
  activeCatalogPlugin = plugin;
  activeCatalog = run.catalog;
  activeCatalogSeason = 'all';
  catalogSelectedIds.clear();
  catalogChoiceMap.clear();
  catalogStatusMap.clear();
  renderCatalogView();
  if (statusEl) {
    statusEl.textContent = activeCatalog.totalEpisodes > 0
      ? `Found ${activeCatalog.totalEpisodes} item(s) across ${activeCatalog.seasons.length} season(s) via ${plugin.name}.`
      : `${plugin.name} returned 0 items for this page.`;
  }
}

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

  const domDefVLang = lastTabState?.effective?.defaultVideoLanguage || loadedSettings.defaultVideoLanguage || '';
  const domDefALangs = (Array.isArray(lastTabState?.effective?.defaultAudioLanguages) && lastTabState.effective.defaultAudioLanguages.length > 0)
    ? lastTabState.effective.defaultAudioLanguages
    : (Array.isArray(loadedSettings.defaultAudioLanguages) ? loadedSettings.defaultAudioLanguages : []);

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
    const langSel = buildLanguageSelect(domDefVLang || v.language, 'videoLangIdx', i);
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
    const langSel = buildLanguageSelect(domDefALangs[i] || a.language, 'audioLangIdx', i);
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
    const langSel = buildLanguageSelect(domDefALangs[0] || '', 'muxedAudioLang', 0);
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

function createHosterFaviconEl(job) {
  const fav = resolveHosterFavicon(job);
  const makeFallback = () => {
    const sp = document.createElement('span');
    sp.className = 'job-favicon-fallback';
    sp.textContent = fav.monogram;
    sp.title = fav.tooltip;
    return sp;
  };
  if (!fav.primaryUrl) return makeFallback();
  const img = document.createElement('img');
  img.className = 'job-favicon';
  img.width = 16;
  img.height = 16;
  img.alt = fav.host || '';
  img.title = fav.tooltip;
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  let triedFallback = false;
  img.onerror = () => {
    if (!triedFallback && fav.fallbackUrl) {
      triedFallback = true;
      img.src = fav.fallbackUrl;
      return;
    }
    img.replaceWith(makeFallback());
  };
  img.src = fav.primaryUrl;
  return img;
}

const expandedJobMetaIds = new Set();
let globalSpeedHistory = [];
const jobSpeedHistoryMap = new Map();
let lastSpeedPollMs = 0;
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function resolveJobSpeedHistory(job) {
  if (Array.isArray(job?.speedHistory) && job.speedHistory.length > 0) {
    return job.speedHistory;
  }
  const tracked = jobSpeedHistoryMap.get(job?.id);
  if (tracked && tracked.length > 0) return tracked;
  if (job?.speedBps > 0) return [job.speedBps];
  return [];
}

function recordPollSpeedSamples(jobs, { force = false } = {}) {
  const now = Date.now();
  if (!force && lastSpeedPollMs > 0 && (now - lastSpeedPollMs) < 900) return;
  lastSpeedPollMs = now;
  const list = Array.isArray(jobs) ? jobs : [];
  const validIds = new Set(list.map((j) => j.id));
  for (const id of [...jobSpeedHistoryMap.keys()]) {
    if (!validIds.has(id)) jobSpeedHistoryMap.delete(id);
  }
  let aggBps = 0;
  let anyActive = false;
  for (const j of list) {
    const isTransferring = j.state === 'downloading' || j.state === 'recording';
    if (isTransferring) {
      anyActive = true;
      aggBps += Math.max(0, Number(j.speedBps) || 0);
    }
    if (Array.isArray(j.speedHistory) && j.speedHistory.length > 0) {
      jobSpeedHistoryMap.set(j.id, j.speedHistory.slice(-60));
    } else if (isTransferring) {
      jobSpeedHistoryMap.set(j.id, appendSpeedSample(jobSpeedHistoryMap.get(j.id), j.speedBps || 0, 60));
    } else if (j.state === 'paused') {
      const cur = jobSpeedHistoryMap.get(j.id) || [];
      if (cur.length === 0 || cur[cur.length - 1] !== 0) {
        jobSpeedHistoryMap.set(j.id, appendSpeedSample(cur, 0, 60));
      }
    } else if (j.state === 'done' && !jobSpeedHistoryMap.has(j.id) && j.speedBps > 0) {
      jobSpeedHistoryMap.set(j.id, [Math.round(j.speedBps)]);
    }
  }
  if (anyActive || (globalSpeedHistory.length > 0 && globalSpeedHistory[globalSpeedHistory.length - 1] > 0)) {
    globalSpeedHistory = appendSpeedSample(globalSpeedHistory, aggBps, 60);
  }
}

function createSparklineElement(job, { compact = false } = {}) {
  const samples = resolveJobSpeedHistory(job);
  const w = compact ? 76 : 108;
  const h = compact ? 18 : 22;
  const geom = buildSparklineGeometry(samples, { width: w, height: h, pad: 2 });
  const stateClass = job.state === 'done'
    ? 'done'
    : (job.state === 'paused' ? 'paused' : ((job.state === 'failed' || job.state === 'cancelled') ? 'failed' : 'active'));

  const wrap = document.createElement('div');
  wrap.className = `job-sparkline-wrap ${stateClass}`;
  wrap.dataset.jobSparklineSlot = '1';
  wrap.title = geom.hasData
    ? `Download speed history (${samples.length} sample${samples.length === 1 ? '' : 's'}) · Now: ${fmtRate(geom.latestBps)} · Peak: ${fmtRate(geom.maxBps)} · Avg: ${fmtRate(geom.avgBps)}`
    : 'Download speed history — waiting for throughput samples';

  const svg = svgEl('svg', {
    class: 'job-sparkline',
    width: w,
    height: h,
    viewBox: `0 0 ${w} ${h}`,
    'aria-hidden': 'true',
  });
  if (geom.hasData) {
    svg.appendChild(svgEl('polygon', { class: 'spark-area', points: geom.areaPoints }));
    svg.appendChild(svgEl('polyline', { class: 'spark-line', points: geom.linePoints }));
    const lastPt = geom.points[geom.points.length - 1];
    if (lastPt && (job.state === 'downloading' || job.state === 'recording')) {
      svg.appendChild(svgEl('circle', { class: 'spark-dot', cx: lastPt.x, cy: lastPt.y, r: 2.2 }));
    }
  } else {
    svg.appendChild(svgEl('line', {
      class: 'dash-grid-line',
      x1: 2,
      y1: h - 3,
      x2: w - 2,
      y2: h - 3,
    }));
  }
  wrap.appendChild(svg);

  if (!compact) {
    const lbl = document.createElement('span');
    lbl.className = 'job-spark-peak';
    lbl.textContent = geom.hasData
      ? ((job.state === 'downloading' || job.state === 'recording') ? fmtRate(geom.latestBps) : `max ${fmtRate(geom.maxBps)}`)
      : '—';
    wrap.appendChild(lbl);
  }
  return wrap;
}

function renderDashboard(jobs) {
  const host = document.getElementById('dl-dashboard');
  if (!host) return;
  const m = computeDashboardMetrics(jobs, globalSpeedHistory);
  host.innerHTML = '';

  const kpis = document.createElement('div');
  kpis.className = 'dash-kpis';
  const makeKpi = (label, value, sub, valueClass = '') => {
    const card = document.createElement('div');
    card.className = 'kpi-card';
    const l = document.createElement('div');
    l.className = 'kpi-label';
    l.textContent = label;
    const v = document.createElement('div');
    v.className = `kpi-value${valueClass ? ` ${valueClass}` : ''}`;
    v.textContent = value;
    const s = document.createElement('div');
    s.className = 'kpi-sub';
    s.textContent = sub;
    card.append(l, v, s);
    return card;
  };

  const donePct = m.totalCount > 0 ? Math.round((m.doneCount / m.totalCount) * 100) : 0;
  kpis.append(
    makeKpi(
      'Live Speed',
      fmtRate(m.currentAggregateBps),
      `Peak ${fmtRate(m.peakAggregateBps)} · Avg ${fmtRate(m.avgAggregateBps)}`,
      m.currentAggregateBps > 0 ? 'accent' : '',
    ),
    makeKpi(
      'Total Downloaded',
      fmtSize(m.totalBytesDownloaded),
      `${m.totalCount} download${m.totalCount === 1 ? '' : 's'} tracked`,
    ),
    makeKpi(
      'Active / Paused',
      `${m.activeCount} / ${m.pausedCount}`,
      m.activeCount > 0 ? `${m.activeCount} transferring now` : (m.pausedCount > 0 ? `${m.pausedCount} paused` : 'Queue idle'),
    ),
    makeKpi(
      'Completed / Failed',
      `${m.doneCount} / ${m.failedCount}`,
      `${donePct}% finished`,
      m.doneCount > 0 && m.failedCount === 0 ? 'ok' : '',
    ),
  );
  host.appendChild(kpis);

  const charts = document.createElement('div');
  charts.className = 'dash-charts';

  // Left card: Aggregate Throughput Chart
  const speedCard = document.createElement('div');
  speedCard.className = 'dash-card';
  const scHead = document.createElement('div');
  scHead.className = 'dash-card-head';
  const scTitle = document.createElement('h4');
  scTitle.textContent = 'Aggregate Throughput';
  const scStats = document.createElement('span');
  scStats.className = 'dash-stats';
  scStats.textContent = m.speedChart.hasData
    ? `Now ${fmtRate(m.currentAggregateBps)} · Peak ${fmtRate(m.peakAggregateBps)}`
    : 'No active throughput yet';
  scHead.append(scTitle, scStats);

  const scBox = document.createElement('div');
  scBox.className = 'dash-chart-box';
  if (m.speedChart.hasData) {
    const svg = svgEl('svg', {
      class: 'dash-chart-svg',
      viewBox: `0 0 ${m.speedChart.width} ${m.speedChart.height}`,
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': `Aggregate download speed chart, current ${fmtRate(m.currentAggregateBps)}, peak ${fmtRate(m.peakAggregateBps)}`,
    });
    for (const frac of [0.25, 0.5, 0.75]) {
      const gy = Math.round((m.speedChart.pad + frac * (m.speedChart.height - 2 * m.speedChart.pad)) * 10) / 10;
      svg.appendChild(svgEl('line', {
        class: 'dash-grid-line',
        x1: m.speedChart.pad,
        y1: gy,
        x2: m.speedChart.width - m.speedChart.pad,
        y2: gy,
      }));
    }
    svg.appendChild(svgEl('polygon', { class: 'dash-area', points: m.speedChart.areaPoints }));
    svg.appendChild(svgEl('polyline', { class: 'dash-line', points: m.speedChart.linePoints }));
    const lastPt = m.speedChart.points[m.speedChart.points.length - 1];
    if (lastPt) {
      svg.appendChild(svgEl('circle', { class: 'dash-dot', cx: lastPt.x, cy: lastPt.y, r: 3.5 }));
    }
    scBox.appendChild(svg);
  } else {
    const empty = document.createElement('div');
    empty.className = 'dash-empty';
    empty.textContent = 'Start a download to view live throughput history.';
    scBox.appendChild(empty);
  }
  speedCard.append(scHead, scBox);

  // Right card: Queue Status + Top Hosters Breakdown
  const mixCard = document.createElement('div');
  mixCard.className = 'dash-card';
  const mixHead = document.createElement('div');
  mixHead.className = 'dash-card-head';
  const mixTitle = document.createElement('h4');
  mixTitle.textContent = 'Queue & Hoster Breakdown';
  const mixStats = document.createElement('span');
  mixStats.className = 'dash-stats';
  mixStats.textContent = `${m.hostBreakdown.length} hoster${m.hostBreakdown.length === 1 ? '' : 's'}`;
  mixHead.append(mixTitle, mixStats);
  mixCard.appendChild(mixHead);

  const stTrack = document.createElement('div');
  stTrack.className = 'status-bar-track';
  for (const seg of m.statusBreakdown) {
    if (seg.count <= 0) continue;
    const el = document.createElement('div');
    el.className = `status-seg ${seg.key}`;
    el.style.width = `${seg.pct}%`;
    el.title = `${seg.label}: ${seg.count} (${seg.pct}%)`;
    stTrack.appendChild(el);
  }
  mixCard.appendChild(stTrack);

  const legend = document.createElement('div');
  legend.className = 'status-legend';
  for (const seg of m.statusBreakdown) {
    if (seg.count <= 0 && m.totalCount > 0) continue;
    const item = document.createElement('span');
    item.className = 'status-legend-item';
    const dot = document.createElement('span');
    dot.className = `legend-dot ${seg.key}`;
    item.append(dot, document.createTextNode(`${seg.label} (${seg.count})`));
    legend.appendChild(item);
  }
  mixCard.appendChild(legend);

  const hostBars = document.createElement('div');
  hostBars.className = 'host-bars';
  if (m.hostBreakdown.length === 0) {
    const emptyH = document.createElement('div');
    emptyH.className = 'dash-empty';
    emptyH.textContent = 'No hoster traffic yet.';
    hostBars.appendChild(emptyH);
  } else {
    for (const h of m.hostBreakdown.slice(0, 4)) {
      const row = document.createElement('div');
      row.className = 'host-bar-row';
      const top = document.createElement('div');
      top.className = 'host-bar-top';
      const fav = createHosterFaviconEl(h.sampleJob || { host: h.host });
      const name = document.createElement('span');
      name.className = 'host-bar-name';
      name.textContent = h.host;
      name.title = `${h.host} · ${h.count} file(s)`;
      const meta = document.createElement('span');
      meta.className = 'host-bar-meta';
      meta.textContent = `${fmtSize(h.bytesDownloaded)}${h.activeBps > 0 ? ` · ${fmtRate(h.activeBps)}` : ''} (${Math.round(h.pct)}%)`;
      top.append(fav, name, meta);
      const track = document.createElement('div');
      track.className = 'host-bar-track';
      const fill = document.createElement('div');
      fill.className = 'host-bar-fill';
      fill.style.width = `${Math.max(4, Math.min(100, h.pct))}%`;
      track.appendChild(fill);
      row.append(top, track);
      hostBars.appendChild(row);
    }
  }
  mixCard.appendChild(hostBars);

  charts.append(speedCard, mixCard);
  host.appendChild(charts);
}

function formatRetrievedMetaShort(rm) {
  if (!rm || typeof rm !== 'object') return '';
  if (rm.kind === 'show') {
    const se = (rm.season != null && rm.episode != null)
      ? ` S${String(rm.season).padStart(2, '0')}E${String(rm.episode).padStart(2, '0')}`
      : '';
    const epName = rm.episodename ? ` — ${rm.episodename}` : '';
    return `📺 ${rm.showname || rm.name || 'Show'}${se}${epName}${rm.source ? ` [${rm.source}]` : ''}`;
  }
  const yr = rm.year ? ` (${rm.year})` : '';
  return `🎬 ${rm.name || rm.title || 'Movie'}${yr}${rm.source ? ` [${rm.source}]` : ''}`;
}

function formatStreamMetaSummary(j) {
  const parts = [];
  const rmShort = formatRetrievedMetaShort(j.resolvedMeta);
  if (rmShort) parts.push(rmShort);
  if (j.metadata?.title) parts.push(`Title: "${j.metadata.title}"`);
  const vBits = [j.videoLanguage ? j.videoLanguage.toUpperCase() : '', j.metadata?.videoTitle ? `"${j.metadata.videoTitle}"` : ''].filter(Boolean).join(' ');
  if (vBits) parts.push(`Video: ${vBits}`);
  const audios = Array.isArray(j.audioTracks) ? j.audioTracks : [];
  if (audios.length > 0) {
    audios.forEach((a, i) => {
      const aBits = [a.language ? a.language.toUpperCase() : '', a.title ? `"${a.title}"` : ''].filter(Boolean).join(' ');
      if (aBits) parts.push(`Audio #${i + 1}: ${aBits}`);
    });
  } else if (j.videoAudioLanguage || j.videoAudioTitle) {
    const mBits = [j.videoAudioLanguage ? j.videoAudioLanguage.toUpperCase() : '', j.videoAudioTitle ? `"${j.videoAudioTitle}"` : ''].filter(Boolean).join(' ');
    if (mBits) parts.push(`Audio: ${mBits}`);
  }
  const subs = Array.isArray(j.subtitleTracks) ? j.subtitleTracks : [];
  subs.forEach((s, i) => {
    const sBits = [s.language ? s.language.toUpperCase() : '', s.title ? `"${s.title}"` : ''].filter(Boolean).join(' ');
    if (sBits) parts.push(`Sub #${i + 1}: ${sBits}`);
  });
  return parts.join(' · ');
}

function buildJobMetaEditor(j) {
  const panel = document.createElement('div');
  panel.className = 'job-meta-panel';
  panel.dataset.jobMetaPanelId = j.id;
  const editable = Boolean(j.metadataEditable);

  // 1) Retrieved online/local metadata box
  const retBox = document.createElement('div');
  retBox.className = 'job-meta-retrieved';
  const rm = j.resolvedMeta;
  const retText = document.createElement('div');
  if (rm) {
    const locTitles = Object.entries(rm.titles || {}).filter(([, v]) => v).map(([k, v]) => `${k.toUpperCase()}: "${v}"`).join(' · ');
    const locEps = Object.entries(rm.episodeTitles || {}).filter(([, v]) => v).map(([k, v]) => `${k.toUpperCase()}: "${v}"`).join(' · ');
    retText.innerHTML = '';
    const line1 = document.createElement('div');
    line1.style.fontWeight = '600';
    line1.textContent = formatRetrievedMetaShort(rm);
    retText.appendChild(line1);
    if (locTitles) {
      const l2 = document.createElement('div');
      l2.className = 'muted';
      l2.textContent = `Localized titles: ${locTitles}`;
      retText.appendChild(l2);
    }
    if (locEps) {
      const l3 = document.createElement('div');
      l3.className = 'muted';
      l3.textContent = `Episode titles: ${locEps}`;
      retText.appendChild(l3);
    }
  } else {
    retText.className = 'muted';
    retText.textContent = 'No online Movie/Show metadata retrieved yet.';
  }
  retBox.appendChild(retText);

  const metaStatus = document.createElement('div');
  metaStatus.className = 'muted';
  metaStatus.style.fontSize = '11px';

  if (editable) {
    const lookupBtn = document.createElement('button');
    lookupBtn.type = 'button';
    lookupBtn.className = 'btn sm secondary';
    lookupBtn.textContent = 'Lookup & Apply Preset';
    lookupBtn.title = 'Query TVmaze / IMDb / Wikidata and populate fields below using the active template preset';
    lookupBtn.onclick = async () => {
      if (!api) return;
      metaStatus.textContent = 'Looking up metadata…';
      const r = await api.runtime.sendMessage({
        type: 'lookupMetadata',
        payload: {
          title: fnInp.value.trim() || j.filename,
          pageUrl: j.metadata?.sourceUrl || j.sourceUrl || '',
          online: loadedSettings.enableMetadataLookup !== false,
        },
      });
      if (!r?.ok) {
        metaStatus.textContent = `Lookup failed: ${r?.error || 'companion offline'}`;
        return;
      }
      const pid = document.getElementById('preset-select')?.value || loadedSettings.defaultPresetId || 'bilingual-de-en';
      const preset = resolvePresetById(pid, loadedSettings.userPresets || []);
      const applied = applyMediaPreset(preset, {
        ...r,
        domain: j.host || '',
        container: j.container || 'mkv',
        mediaInfo: j.mediaInfo || null,
      }, { audioCount: Math.max(1, (j.audioTracks || []).length), subtitleCount: (j.subtitleTracks || []).length });
      if (applied.filename) fnInp.value = applied.filename;
      if (applied.containerTitle) titleInp.value = applied.containerTitle;
      vTitleInp.value = applied.videoTitle || '';
      if (applied.videoLanguage) vLangSel.value = normalizeIso639(applied.videoLanguage) || applied.videoLanguage;
      audioInputs.forEach((entry, idx) => {
        const tr = applied.audioTracks[idx];
        if (!tr) return;
        if (tr.language) entry.langSel.value = normalizeIso639(tr.language) || tr.language;
        if (tr.title) entry.titleInp.value = tr.title;
      });
      if (muxAudioTitleInp && applied.audioTracks[0]) {
        muxAudioTitleInp.value = applied.audioTracks[0].title || '';
        if (applied.audioTracks[0].language) {
          muxAudioLangSel.value = normalizeIso639(applied.audioTracks[0].language) || applied.audioTracks[0].language;
        }
      }
      subInputs.forEach((entry, idx) => {
        const tr = applied.subtitleTracks[idx];
        if (!tr) return;
        if (tr.language) entry.langSel.value = normalizeIso639(tr.language) || tr.language;
        if (tr.title) entry.titleInp.value = tr.title;
      });
      panel._pendingResolvedMeta = r;
      metaStatus.textContent = `Retrieved ${formatRetrievedMetaShort(r)} — review fields and click Save metadata.`;
    };
    retBox.appendChild(lookupBtn);
  }
  panel.appendChild(retBox);

  // 2) Core filename / container title / video stream metadata
  const grid = document.createElement('div');
  grid.className = 'job-meta-grid';

  const makeField = (labelText, inputEl) => {
    const f = document.createElement('div');
    f.className = 'field';
    const l = document.createElement('label');
    l.textContent = labelText;
    f.append(l, inputEl);
    return f;
  };

  const fnInp = document.createElement('input');
  fnInp.type = 'text';
  fnInp.value = j.filename || '';
  fnInp.disabled = !editable;

  const titleInp = document.createElement('input');
  titleInp.type = 'text';
  titleInp.value = j.metadata?.title || '';
  titleInp.disabled = !editable;

  const vTitleInp = document.createElement('input');
  vTitleInp.type = 'text';
  vTitleInp.value = j.metadata?.videoTitle || '';
  vTitleInp.placeholder = 'Empty (clean)';
  vTitleInp.disabled = !editable;

  const vLangSel = buildLanguageSelect(j.videoLanguage || '', 'jobVideoLang', j.id);
  vLangSel.style.marginLeft = '0';
  vLangSel.style.maxWidth = '100%';
  vLangSel.disabled = !editable;

  const commentInp = document.createElement('input');
  commentInp.type = 'text';
  commentInp.value = j.metadata?.comment || '';
  commentInp.placeholder = 'Optional note';
  commentInp.disabled = !editable;

  const srcUrlInp = document.createElement('input');
  srcUrlInp.type = 'text';
  srcUrlInp.value = j.metadata?.sourceUrl || j.sourceUrl || '';
  srcUrlInp.disabled = !editable;

  grid.append(
    makeField('Output filename (without extension)', fnInp),
    makeField('Container title (MKV / MP4)', titleInp),
    makeField('Video stream name', vTitleInp),
    makeField('Video stream language', vLangSel),
    makeField('Source URL metadata', srcUrlInp),
    makeField('Comment metadata', commentInp),
  );
  panel.appendChild(grid);

  // 3) Audio & Subtitle track metadata rows
  const audioInputs = [];
  let muxAudioTitleInp = null;
  let muxAudioLangSel = null;
  const subInputs = [];

  const tracksWrap = document.createElement('div');
  tracksWrap.style.display = 'flex';
  tracksWrap.style.flexDirection = 'column';
  tracksWrap.style.gap = '5px';

  const audios = Array.isArray(j.audioTracks) ? j.audioTracks : [];
  if (audios.length > 0) {
    audios.forEach((a, idx) => {
      const r = document.createElement('div');
      r.className = 'job-meta-track-row';
      const lbl = document.createElement('span');
      lbl.className = 'badge muted';
      lbl.textContent = `Audio #${idx + 1}`;
      const tInp = document.createElement('input');
      tInp.type = 'text';
      tInp.className = 'track-title-input';
      tInp.style.flex = '1';
      tInp.value = a.title || '';
      tInp.placeholder = 'MKV audio stream name…';
      tInp.disabled = !editable;
      const lSel = buildLanguageSelect(a.language || '', 'jobAudLang', `${j.id}_${idx}`);
      lSel.style.marginLeft = '0';
      lSel.disabled = !editable;
      audioInputs.push({ index: idx, titleInp: tInp, langSel: lSel });
      r.append(lbl, tInp, lSel);
      tracksWrap.appendChild(r);
    });
  } else {
    const r = document.createElement('div');
    r.className = 'job-meta-track-row';
    const lbl = document.createElement('span');
    lbl.className = 'badge muted';
    lbl.textContent = 'Muxed Audio';
    muxAudioTitleInp = document.createElement('input');
    muxAudioTitleInp.type = 'text';
    muxAudioTitleInp.className = 'track-title-input';
    muxAudioTitleInp.style.flex = '1';
    muxAudioTitleInp.value = j.videoAudioTitle || '';
    muxAudioTitleInp.placeholder = 'MKV audio stream name…';
    muxAudioTitleInp.disabled = !editable;
    muxAudioLangSel = buildLanguageSelect(j.videoAudioLanguage || '', 'jobMuxAudLang', j.id);
    muxAudioLangSel.style.marginLeft = '0';
    muxAudioLangSel.disabled = !editable;
    r.append(lbl, muxAudioTitleInp, muxAudioLangSel);
    tracksWrap.appendChild(r);
  }

  const subs = Array.isArray(j.subtitleTracks) ? j.subtitleTracks : [];
  subs.forEach((s, idx) => {
    const r = document.createElement('div');
    r.className = 'job-meta-track-row';
    const lbl = document.createElement('span');
    lbl.className = 'badge muted';
    lbl.textContent = `Sub #${idx + 1}`;
    const tInp = document.createElement('input');
    tInp.type = 'text';
    tInp.className = 'track-title-input';
    tInp.style.flex = '1';
    tInp.value = s.title || '';
    tInp.placeholder = 'MKV subtitle stream name…';
    tInp.disabled = !editable;
    const lSel = buildLanguageSelect(s.language || '', 'jobSubLang', `${j.id}_${idx}`);
    lSel.style.marginLeft = '0';
    lSel.disabled = !editable;
    subInputs.push({ index: idx, titleInp: tInp, langSel: lSel });
    r.append(lbl, tInp, lSel);
    tracksWrap.appendChild(r);
  });
  panel.appendChild(tracksWrap);

  // 4) Flags + Save button
  const foot = document.createElement('div');
  foot.style.display = 'flex';
  foot.style.alignItems = 'center';
  foot.style.gap = '12px';
  foot.style.flexWrap = 'wrap';

  const stripLabel = document.createElement('label');
  const stripCb = document.createElement('input');
  stripCb.type = 'checkbox';
  stripCb.checked = j.metadata?.stripExisting !== false;
  stripCb.disabled = !editable;
  stripLabel.append(stripCb, document.createTextNode(' Clean existing tags'));

  const embedLabel = document.createElement('label');
  const embedCb = document.createElement('input');
  embedCb.type = 'checkbox';
  embedCb.checked = j.metadata?.embedSourceUrl !== false;
  embedCb.disabled = !editable;
  embedLabel.append(embedCb, document.createTextNode(' Embed source URL'));

  foot.append(stripLabel, embedLabel, metaStatus);
  if (editable) {
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn sm';
    saveBtn.style.marginLeft = 'auto';
    saveBtn.textContent = 'Save metadata';
    saveBtn.onclick = async () => {
      const updates = {
        filename: fnInp.value.trim() || j.filename,
        videoLanguage: vLangSel.value,
        metadata: {
          title: titleInp.value.trim(),
          videoTitle: vTitleInp.value.trim(),
          sourceUrl: srcUrlInp.value.trim(),
          comment: commentInp.value.trim(),
          stripExisting: stripCb.checked,
          embedSourceUrl: embedCb.checked,
        },
        ...(muxAudioTitleInp ? { videoAudioTitle: muxAudioTitleInp.value.trim(), videoAudioLanguage: muxAudioLangSel.value } : {}),
        ...(audioInputs.length > 0 ? { audioTracks: audioInputs.map((a) => ({ index: a.index, language: a.langSel.value, title: a.titleInp.value.trim() })) } : {}),
        ...(subInputs.length > 0 ? { subtitleTracks: subInputs.map((s) => ({ index: s.index, language: s.langSel.value, title: s.titleInp.value.trim() })) } : {}),
        ...(panel._pendingResolvedMeta ? { resolvedMeta: panel._pendingResolvedMeta } : {}),
      };
      if (!api) {
        metaStatus.textContent = 'Preview mode: metadata updated locally.';
        return;
      }
      saveBtn.disabled = true;
      const res = await api.runtime.sendMessage({ type: 'updateJobMetadata', jobId: j.id, updates });
      saveBtn.disabled = false;
      if (!res?.ok) {
        metaStatus.textContent = `Save failed: ${res?.error || 'muxing already started'}`;
        return;
      }
      delete panel._pendingResolvedMeta;
      metaStatus.textContent = 'Saved! Will be embedded when muxing starts.';
      const r = await api.runtime.sendMessage({ type: 'getJobs' });
      if (r?.ok) {
        lastJobs = r.jobs || [];
        renderJobsInto(document.getElementById('jobs'), lastJobs, false);
        const rowEl = document.querySelector(`#jobs-full .job-row[data-job-row-id="${j.id}"]`);
        if (rowEl && res.job) {
          const nameEl = rowEl.querySelector('.name');
          if (nameEl) nameEl.textContent = `${res.job.filename}.${res.job.container}`;
          const sumEl = rowEl.querySelector('.job-meta-summary');
          if (sumEl) sumEl.textContent = formatStreamMetaSummary(res.job);
        }
      }
    };
    foot.appendChild(saveBtn);
  } else {
    metaStatus.style.marginLeft = 'auto';
    metaStatus.textContent = 'Metadata locked (muxing/finished)';
  }
  panel.appendChild(foot);
  return panel;
}

function updateJobRowsInPlace(box, jobs) {
  const byId = new Map((jobs || []).map((j) => [j.id, j]));
  for (const row of box.querySelectorAll('.job-row[data-job-row-id]')) {
    const j = byId.get(row.dataset.jobRowId);
    if (!j) continue;
    const pct = j.state === 'done'
      ? 100
      : (j.totalBytes > 0 ? Math.min(100, Math.round((j.bytesDownloaded / j.totalBytes) * 100))
        : (j.segmentsTotal > 0 ? Math.min(100, Math.round((j.segmentsDone / j.segmentsTotal) * 100)) : 0));
    const nameEl = row.querySelector('.name');
    if (nameEl) nameEl.textContent = `${j.filename}.${j.container}`;
    const badge = row.querySelector('[data-job-state-badge]');
    if (badge) {
      badge.className = `badge ${j.state === 'done' ? 'mp4' : j.state === 'failed' ? 'drm' : j.state === 'recording' ? 'live' : j.state === 'paused' ? 'paused' : ''}`;
      badge.textContent = j.state === 'recording' ? 'LIVE REC' : (j.state === 'paused' ? 'PAUSED' : j.state);
    }
    const metaStBadge = row.querySelector('[data-job-meta-status]');
    if (metaStBadge) {
      if (j.metadataStatus === 'resolving') {
        metaStBadge.textContent = 'resolving meta…';
        metaStBadge.classList.remove('hidden');
      } else if (j.metadataStatus === 'edited') {
        metaStBadge.textContent = 'meta edited';
        metaStBadge.classList.remove('hidden');
      } else {
        metaStBadge.classList.add('hidden');
      }
    }
    const sumEl = row.querySelector('.job-meta-summary');
    if (sumEl) {
      const nextSum = formatStreamMetaSummary(j);
      if (nextSum) sumEl.textContent = nextSum;
    }
    const bar = row.querySelector('.progress-bar.segmented');
    if (bar) {
      bar.innerHTML = '';
      for (const sb of normalizeSegmentBars(j.segmentStates, pct, j.state)) {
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
    }
    const sparkSlot = row.querySelector('[data-job-sparkline-slot]');
    if (sparkSlot) {
      const compact = box.id === 'jobs';
      sparkSlot.replaceWith(createSparklineElement(j, { compact }));
    }
    const activeChunks = Array.isArray(j.segmentStates) ? j.segmentStates.filter((s) => s?.state === 'active').length : 0;
    const info = row.querySelector('[data-job-info-line]');
    if (info) {
      const tempNote = j.tempFile ? ` · temp → ${j.filename}.${j.container}` : '';
      info.textContent = j.state === 'done'
        ? `${fmtSize(j.bytesDownloaded)} · saved to ${j.outputPath || 'Downloads'}`
        : j.state === 'failed'
          ? `Error: ${j.error}`
          : j.state === 'recording'
            ? `Recording live · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone} segs · ${fmtRate(j.speedBps)}${tempNote}`
            : `${pct}% · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone}/${j.segmentsTotal || '?'} segs${activeChunks > 0 ? ` · ${activeChunks}/${j.effectiveConnections || activeChunks} active chunks` : ''} · ${fmtRate(j.speedBps)}${j.etaSeconds ? ` · ETA ${j.etaSeconds}s` : ''}${tempNote}`;
    }
  }
}

function renderJobsInto(box, jobs, withCheckboxes = false) {
  if (!box) return;
  const hasOpenMetaEditor = withCheckboxes && (
    expandedJobMetaIds.size > 0
    || Boolean(document.activeElement?.closest?.('.job-meta-panel'))
    || Boolean(document.activeElement?.dataset?.liveConnInput?.startsWith('job:'))
  );
  if (hasOpenMetaEditor && box.querySelector('.job-row[data-job-row-id]')) {
    const curIds = [...box.querySelectorAll('.job-row[data-job-row-id]')].map((el) => el.dataset.jobRowId);
    const nextIds = (jobs || []).map((j) => j.id);
    if (curIds.length === nextIds.length && curIds.every((id, i) => id === nextIds[i])) {
      updateJobRowsInPlace(box, jobs);
      return;
    }
  }
  box.innerHTML = '';
  if (!jobs?.length) {
    box.innerHTML = '<div class="muted">No downloads yet.</div>';
    return;
  }
  for (const j of jobs) {
    const row = document.createElement('div');
    row.className = 'job-row';
    row.dataset.jobRowId = j.id;
    const pct = j.state === 'done'
      ? 100
      : (j.totalBytes > 0 ? Math.min(100, Math.round((j.bytesDownloaded / j.totalBytes) * 100))
        : (j.segmentsTotal > 0 ? Math.min(100, Math.round((j.segmentsDone / j.segmentsTotal) * 100)) : 0));
    const isActive = ['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing'].includes(j.state);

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
    const favEl = createHosterFaviconEl(j);
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `${j.filename}.${j.container}`;
    const badge = document.createElement('span');
    badge.className = `badge ${j.state === 'done' ? 'mp4' : j.state === 'failed' ? 'drm' : j.state === 'recording' ? 'live' : j.state === 'paused' ? 'paused' : ''}`;
    badge.dataset.jobStateBadge = '1';
    badge.textContent = j.state === 'recording' ? 'LIVE REC' : (j.state === 'paused' ? 'PAUSED' : j.state);
    top.append(favEl, name, badge);

    const metaSt = document.createElement('span');
    metaSt.className = `badge muted${(isActive && (j.metadataStatus === 'resolving' || j.metadataStatus === 'edited')) ? '' : ' hidden'}`;
    metaSt.dataset.jobMetaStatus = '1';
    metaSt.textContent = j.metadataStatus === 'resolving' ? 'resolving meta…' : 'meta edited';
    top.appendChild(metaSt);

    const miText = formatMediaPillText(j.mediaInfo);
    if (miText) {
      const mp = document.createElement('span');
      mp.className = 'media-pill';
      mp.textContent = miText;
      mp.title = 'Live media telemetry probed from first downloaded block via ffprobe';
      top.appendChild(mp);
    }
    if (withCheckboxes) {
      const metaBtn = document.createElement('button');
      metaBtn.type = 'button';
      metaBtn.className = `btn sm ${expandedJobMetaIds.has(j.id) ? '' : 'secondary'}`;
      metaBtn.textContent = j.metadataEditable ? 'Edit meta' : 'View meta';
      metaBtn.title = j.metadataEditable
        ? 'Inspect retrieved metadata and edit MKV/MP4 stream names & languages before muxing'
        : 'Inspect retrieved and embedded stream metadata';
      metaBtn.onclick = () => {
        if (expandedJobMetaIds.has(j.id)) expandedJobMetaIds.delete(j.id);
        else expandedJobMetaIds.add(j.id);
        box.innerHTML = '';
        renderJobsInto(box, lastJobs, true);
      };
      top.appendChild(metaBtn);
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
    if (['queued', 'probing', 'downloading'].includes(j.state)) {
      const pauseBtn = document.createElement('button');
      pauseBtn.className = 'btn sm secondary';
      pauseBtn.textContent = 'Pause';
      pauseBtn.title = 'Pause download (keeps completed chunks so you can resume later)';
      pauseBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'pauseJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs, r.hosts);
      };
      top.appendChild(pauseBtn);
    } else if (j.state === 'paused') {
      const resumeBtn = document.createElement('button');
      resumeBtn.className = 'btn sm';
      resumeBtn.textContent = 'Resume';
      resumeBtn.title = 'Resume paused download from completed chunks';
      resumeBtn.onclick = async () => {
        if (!api) return;
        await api.runtime.sendMessage({ type: 'resumeJob', jobId: j.id });
        const r = await api.runtime.sendMessage({ type: 'getJobs' });
        if (r?.ok) renderJobs(r.jobs, r.hosts);
      };
      top.appendChild(resumeBtn);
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

    const progRow = document.createElement('div');
    progRow.className = 'job-progress-row';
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
    progRow.append(bar, createSparklineElement(j, { compact: !withCheckboxes }));
    row.appendChild(progRow);

    const activeChunks = Array.isArray(j.segmentStates) ? j.segmentStates.filter((s) => s?.state === 'active').length : 0;
    const tempNote = (isActive && j.tempFile) ? ` · temp → ${j.filename}.${j.container}` : '';
    const info = document.createElement('div');
    info.className = 'muted';
    info.dataset.jobInfoLine = '1';
    info.textContent = j.state === 'done'
      ? `${fmtSize(j.bytesDownloaded)} · saved to ${j.outputPath || 'Downloads'}`
      : j.state === 'failed'
        ? `Error: ${j.error}`
        : j.state === 'recording'
          ? `Recording live · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone} segs · ${fmtRate(j.speedBps)}${tempNote}`
          : `${pct}% · ${fmtSize(j.bytesDownloaded)} · ${j.segmentsDone}/${j.segmentsTotal || '?'} segs${activeChunks > 0 ? ` · ${activeChunks}/${j.effectiveConnections || activeChunks} active chunks` : ''} · ${fmtRate(j.speedBps)}${j.etaSeconds ? ` · ETA ${j.etaSeconds}s` : ''}${tempNote}`;
    row.appendChild(info);

    const metaSummaryText = formatStreamMetaSummary(j);
    if (metaSummaryText) {
      const ms = document.createElement('div');
      ms.className = 'job-meta-summary';
      ms.textContent = metaSummaryText;
      row.appendChild(ms);
    }

    if (j.autoAdjusted && j.adjustReason) {
      const why = document.createElement('div');
      why.className = 'conn-reason';
      why.textContent = `⚡ ${j.adjustReason}`;
      row.appendChild(why);
    }
    if (withCheckboxes && expandedJobMetaIds.has(j.id)) {
      row.appendChild(buildJobMetaEditor(j));
    }
    box.appendChild(row);
  }
}

function renderJobs(jobs, hosts = null, { sample = true } = {}) {
  lastJobs = jobs || [];
  if (sample) recordPollSpeedSamples(lastJobs);
  const validIds = new Set(lastJobs.map((j) => j.id));
  for (const id of [...selectedJobIds]) {
    if (!validIds.has(id)) selectedJobIds.delete(id);
  }
  const cnt = document.getElementById('jobs-count');
  if (cnt) cnt.textContent = String(lastJobs.length);
  renderDashboard(lastJobs);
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
  const view = qs.get('view') || qs.get('tab');
  if (view === 'downloads') switchPane('pane-downloads');
  else if (view === 'tabs') switchPane('pane-all-tabs');
  else if (view === 'catalog') switchPane('pane-catalog');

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

  const [jobsRes, tabsRes, pluginsRes] = await Promise.all([
    api.runtime.sendMessage({ type: 'getJobs' }),
    api.runtime.sendMessage({ type: 'getAllTabsStreams' }),
    api.runtime.sendMessage({ type: 'getPlugins' }),
  ]);
  if (jobsRes?.ok) renderJobs(jobsRes.jobs, jobsRes.hosts);
  if (tabsRes?.ok) renderAllTabs(tabsRes.tabs);
  if (pluginsRes?.ok) {
    installedPlugins = sanitizeUserPlugins(pluginsRes.plugins);
    enableBuiltinJsonLd = pluginsRes.enableBuiltinJsonLd !== false;
    catalogPreferencesMap = sanitizeCatalogPreferencesMap(pluginsRes.catalogPreferences);
    populateCatalogPluginDropdown(state?.tab?.url || '');
    const catCnt = document.getElementById('catalog-count');
    if (catCnt && state?.matchingPlugins?.some((p) => !p.builtin)) {
      catCnt.textContent = '★';
    }
    if (view === 'catalog') {
      void scanCatalogPage();
    }
  }
}

document.getElementById('cat-prefs-toggle-btn')?.addEventListener('click', () => {
  catalogPrefsExpanded = !catalogPrefsExpanded;
  renderCatalogPrefsPanel();
});

document.getElementById('cat-combo-add-btn')?.addEventListener('click', async () => {
  const language = document.getElementById('cat-combo-lang')?.value || '';
  const resolution = document.getElementById('cat-combo-res')?.value || '';
  const hoster = document.getElementById('cat-combo-hoster')?.value || '';
  if (!language && !resolution && !hoster) return;
  const prefs = getActiveCatalogServicePrefs();
  await persistActiveCatalogServicePrefs({
    ...prefs,
    comboRules: [...prefs.comboRules, { language, resolution, hoster }],
  });
  applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
  renderCatalogView();
});

document.getElementById('cat-preselect-all-btn')?.addEventListener('click', () => {
  const visible = getVisibleCatalogEpisodes();
  const { exactCount, fallbackCount } = applyServicePrefsToEpisodes(visible, { selectMode: 'all' });
  renderCatalogView();
  const st = document.getElementById('cat-status');
  if (st) st.textContent = `Selected ${visible.length} visible episode(s): ${exactCount} exact preference match(es), ${fallbackCount} fallback(s).`;
});

document.getElementById('cat-preselect-exact-btn')?.addEventListener('click', () => {
  const visible = getVisibleCatalogEpisodes();
  const { selectedIds, exactCount, fallbackCount } = applyServicePrefsToEpisodes(visible, { selectMode: 'exact' });
  renderCatalogView();
  const st = document.getElementById('cat-status');
  if (st) st.textContent = `Selected ${selectedIds.length} exact match(es) (${fallbackCount} fallback episode(s) left unchecked).`;
});

document.getElementById('cat-scan-btn')?.addEventListener('click', () => {
  void scanCatalogPage();
});

document.getElementById('cat-manage-plugins-btn')?.addEventListener('click', () => {
  if (!api) {
    location.href = 'filters.html?tab=plugins';
    return;
  }
  const url = api.runtime.getURL('src/ui/filters.html?tab=plugins');
  api.tabs?.create?.({ url });
});

document.getElementById('cat-select-all')?.addEventListener('click', () => {
  for (const ep of getVisibleCatalogEpisodes()) catalogSelectedIds.add(ep.id);
  renderCatalogView();
});

document.getElementById('cat-select-none')?.addEventListener('click', () => {
  for (const ep of getVisibleCatalogEpisodes()) catalogSelectedIds.delete(ep.id);
  renderCatalogView();
});

document.getElementById('cat-bulk-lang')?.addEventListener('change', (e) => {
  const val = e.target.value;
  if (!val) return;
  for (const ep of getVisibleCatalogEpisodes()) {
    const ch = catalogChoiceMap.get(ep.id) || {};
    if (ep.languages?.includes(val)) ch.language = val;
    const mh = (ep.hosters || []).find((h) => h.language === val);
    if (mh) ch.hosterId = mh.id;
    catalogChoiceMap.set(ep.id, ch);
  }
  e.target.value = '';
  renderCatalogView();
});

document.getElementById('cat-bulk-hoster')?.addEventListener('change', (e) => {
  const val = e.target.value;
  if (!val) return;
  for (const ep of getVisibleCatalogEpisodes()) {
    const ch = catalogChoiceMap.get(ep.id) || {};
    const mh = (ep.hosters || []).find((h) => h.name === val && (!ch.language || !h.language || h.language === ch.language))
      || (ep.hosters || []).find((h) => h.name === val);
    if (mh) {
      ch.hosterId = mh.id;
      if (mh.language) ch.language = mh.language;
      if (mh.resolution) ch.resolution = mh.resolution;
    }
    catalogChoiceMap.set(ep.id, ch);
  }
  e.target.value = '';
  renderCatalogView();
});

document.getElementById('cat-bulk-res')?.addEventListener('change', (e) => {
  const val = e.target.value;
  if (!val) return;
  for (const ep of getVisibleCatalogEpisodes()) {
    const ch = catalogChoiceMap.get(ep.id) || {};
    if (ep.resolutions?.includes(val)) ch.resolution = val;
    const mh = (ep.hosters || []).find((h) => h.resolution === val);
    if (mh) ch.hosterId = mh.id;
    catalogChoiceMap.set(ep.id, ch);
  }
  e.target.value = '';
  renderCatalogView();
});

document.getElementById('cat-download-btn')?.addEventListener('click', async () => {
  const statusEl = document.getElementById('cat-status');
  const selectedEps = getAllCatalogEpisodes().filter((ep) => catalogSelectedIds.has(ep.id));
  if (selectedEps.length === 0) return;
  if (!api) {
    for (const ep of selectedEps) catalogStatusMap.set(ep.id, { kind: 'done', text: 'QUEUED' });
    renderCatalogView();
    if (statusEl) statusEl.textContent = `Preview mode: queued ${selectedEps.length} episode(s).`;
    return;
  }
  const btn = document.getElementById('cat-download-btn');
  if (btn) btn.disabled = true;
  const container = document.getElementById('cat-container')?.value || loadedSettings.defaultContainer || 'mkv';
  const fetchRpc = (url, options) => api.runtime.sendMessage({ type: 'pluginFetch', url, options });
  let queued = 0;
  let tabsOpened = 0;
  let failed = 0;

  for (const ep of selectedEps) {
    catalogStatusMap.set(ep.id, { kind: 'working', text: 'RESOLVING…' });
    renderCatalogView();
    const ch = catalogChoiceMap.get(ep.id) || {};
    const hoster = (ep.hosters || []).find((h) => h.id === ch.hosterId) || ep.hosters?.[0] || null;
    const defaultFilename = ep.season != null && ep.episode != null
      ? `${activeCatalog.title} - S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}`
      : (activeCatalog.kind === 'movie' && activeCatalog.year ? `${activeCatalog.title} (${activeCatalog.year})` : ep.title);

    const resRun = await runPluginResolve(
      activeCatalogPlugin,
      ep,
      { hoster, language: ch.language || hoster?.language || '', resolution: ch.resolution || hoster?.resolution || '', filename: defaultFilename },
      activeCatalogDoc || { url: lastTabState?.tab?.url || '', title: lastTabState?.tab?.title || '' },
      fetchRpc,
    );
    if (!resRun.ok || !resRun.resolved) {
      failed += 1;
      catalogStatusMap.set(ep.id, { kind: 'error', text: 'ERROR', title: resRun.error || 'Resolve failed' });
      renderCatalogView();
      continue;
    }
    const r = resRun.resolved;
    if (r.drm) {
      failed += 1;
      catalogStatusMap.set(ep.id, { kind: 'error', text: 'DRM', title: 'DRM-protected streams cannot be downloaded' });
      renderCatalogView();
      continue;
    }
    const qRes = await api.runtime.sendMessage({
      type: 'queueCatalogItem',
      item: {
        streamUrl: r.streamUrl,
        streamType: r.streamType,
        pageUrl: r.pageUrl || ep.url || lastTabState?.tab?.url || '',
        headers: r.headers,
        filename: r.filename || defaultFilename,
        container,
        pageHost: lastTabState?.host || '',
        faviconUrl: lastTabState?.tab?.favIconUrl || '',
        language: r.language || ch.language || '',
        audioTracks: r.audioTracks,
        subtitleTracks: r.subtitleTracks,
        episodeMeta: {
          kind: activeCatalog.kind,
          show: activeCatalog.title,
          title: activeCatalog.title,
          year: ep.year || activeCatalog.year,
          season: ep.season,
          episode: ep.episode,
          episodeTitle: ep.title,
          posterUrl: ep.posterUrl || activeCatalog.posterUrl || '',
        },
      },
    });
    if (qRes?.ok) {
      if (qRes.mode === 'tab') {
        tabsOpened += 1;
        catalogStatusMap.set(ep.id, { kind: 'done', text: 'TAB OPENED', title: 'Opened watch page for passive stream detection' });
      } else {
        queued += 1;
        catalogStatusMap.set(ep.id, { kind: 'done', text: qRes.deduplicated ? 'IN QUEUE' : 'QUEUED' });
      }
    } else {
      failed += 1;
      catalogStatusMap.set(ep.id, { kind: 'error', text: 'FAILED', title: qRes?.error || 'Could not queue download' });
    }
    renderCatalogView();
  }

  if (btn) btn.disabled = catalogSelectedIds.size === 0;
  if (statusEl) {
    const bits = [];
    if (queued > 0) bits.push(`${queued} queued on companion`);
    if (tabsOpened > 0) bits.push(`${tabsOpened} opened in background tab(s)`);
    if (failed > 0) bits.push(`${failed} failed`);
    statusEl.textContent = `Batch complete: ${bits.join(', ')}.`;
  }
  const jobsRes = await api.runtime.sendMessage({ type: 'getJobs' });
  if (jobsRes?.ok) renderJobs(jobsRes.jobs, jobsRes.hosts);
});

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
  renderJobs(lastJobs, null, { sample: false });
});

document.getElementById('dl-pause-selected')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (selectedJobIds.has(j.id) && ['queued', 'probing', 'downloading'].includes(j.state)) {
      await api.runtime.sendMessage({ type: 'pauseJob', jobId: j.id });
    }
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs, r.hosts);
});

document.getElementById('dl-resume-selected')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (selectedJobIds.has(j.id) && j.state === 'paused') {
      await api.runtime.sendMessage({ type: 'resumeJob', jobId: j.id });
    }
  }
  const r = await api.runtime.sendMessage({ type: 'getJobs' });
  if (r?.ok) renderJobs(r.jobs, r.hosts);
});

document.getElementById('dl-abort-selected')?.addEventListener('click', async () => {
  if (!api) return;
  for (const j of lastJobs) {
    if (selectedJobIds.has(j.id) && ['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing'].includes(j.state)) {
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
    if (['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing'].includes(j.state)) {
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
    if (['queued', 'probing', 'downloading', 'paused', 'recording', 'muxing'].includes(j.state)) {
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
    ...(lastTabState?.host ? { pageHost: lastTabState.host } : {}),
    ...(lastTabState?.tab?.favIconUrl ? { faviconUrl: lastTabState.tab.favIconUrl } : {}),
    video,
    audio,
    subtitles,
    ...(videoLang ? { videoLanguage: videoLang } : {}),
    ...(muxedAudioLang ? { videoAudioLanguage: muxedAudioLang } : {}),
    ...(muxedAudioTitle ? { videoAudioTitle: muxedAudioTitle } : {}),
    ...(lastLookupMeta ? { resolvedMeta: lastLookupMeta } : {}),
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
  const qs = new URLSearchParams(location.search);
  const view = qs.get('view') || qs.get('tab');
  if (view === 'downloads') switchPane('pane-downloads');
  else if (view === 'tabs') switchPane('pane-all-tabs');
  else if (view === 'catalog') switchPane('pane-catalog');
  installedPlugins = [{
    id: 'example-catalog',
    name: 'Example Media Catalog',
    version: '1.0.0',
    enabled: true,
    matches: ['*://*.example.org/*'],
    code: '',
  }];
  populateCatalogPluginDropdown('https://video.example.org/shows/northern-lights');
  catalogPreferencesMap = {
    'example-catalog': normalizeCatalogPreferences({
      priorityOrder: ['language', 'resolution', 'hoster'],
      preferredLanguages: ['deu', 'eng'],
      preferredResolutions: ['1080p', '2160p', '720p'],
      preferredHosters: ['StreamHub HLS', 'ArchiveCDN', 'Mirror MP4'],
      comboRules: [
        { language: 'deu', resolution: '1080p', hoster: 'StreamHub HLS' },
        { language: 'deu', resolution: '1080p', hoster: 'ArchiveCDN' },
        { language: 'deu', resolution: '720p', hoster: 'StreamHub HLS' },
      ],
    }),
  };
  activeCatalogPlugin = DEMO_DATA.catalog.plugin;
  activeCatalog = DEMO_DATA.catalog.data;
  applyServicePrefsToEpisodes(getAllCatalogEpisodes(), { selectMode: 'keep' });
  catalogSelectedIds.add('s1e1');
  catalogSelectedIds.add('s1e2');
  catalogSelectedIds.add('s1e3');
  catalogStatusMap.set('s1e1', { kind: 'done', text: 'QUEUED' });
  renderCatalogView();
  globalSpeedHistory = [
    9_500_000, 14_200_000, 21_600_000, 26_400_000, 29_800_000,
    28_100_000, 24_500_000, 19_200_000, 17_900_000, 18_400_000,
  ];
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
    { tabId: 2, host: 'video.example.org', suggestedFilename: 'Northern Lights - S02E03', accepted: [{ streamType: 'hls', drm: false, autoQueued: true }] },
    { tabId: 3, host: 'talks.example.org', suggestedFilename: 'Rust Async Deep Dive', accepted: [{ streamType: 'dash', drm: false }, { streamType: 'hls', drm: false }] },
    { tabId: 4, host: 'licensed.example.com', suggestedFilename: 'Protected Preview', accepted: [{ streamType: 'dash', drm: true }] },
  ]);
}
