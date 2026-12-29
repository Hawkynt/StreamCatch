// Per-domain filter rule master-detail editor, cloning & audio count rules (live + demo mode).
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  normalizeHostPattern,
  normalizeAudioConstraint,
  buildAudioConstraintFields,
  cloneDomainRule,
  getRuleHostPatterns,
} from '../domain/filters.js';
import { deriveFilename, parseEpisodeInfo } from '../domain/naming.js';
import { LANGUAGES, normalizeIso639, formatLanguageOption } from '../domain/languages.js';
import {
  TEMPLATE_TOKENS,
  BUILTIN_TEMPLATE_PRESETS,
  DEMO_TEMPLATE_SAMPLES,
  applyMediaPreset,
  tokenizeTemplate,
  getAutocompleteTokens,
  resolvePresetById,
} from '../domain/templates.js';
import {
  exportBackupPayload,
  parseBackupPayload,
  applyBackup,
} from '../domain/backup.js';
import {
  BUILTIN_JSONLD_PLUGIN_META,
  BUILTIN_PLUGINS,
  PLUGIN_STARTER_TEMPLATE,
  extractPluginMetadata,
  sanitizeUserPlugins,
} from '../domain/plugins.js';
import { validatePluginInSandbox, runPluginDiscover } from './plugin-runner.js';

const api = (globalThis.browser?.runtime?.id ? globalThis.browser : null)
  || (globalThis.chrome?.runtime?.id ? globalThis.chrome : null);

const DEMO_CONFIG = {
  global: { ...DEFAULT_GLOBAL_FILTER },
  domains: {
    '*.example.org': {
      enabled: true,
      domains: ['*.example.org', 'mirror.example.net'],
      minSizeBytes: 524288,
      minDurationSeconds: 15,
      minHeight: 240,
      requireVideo: true,
      minAudioTracks: 1,
      maxAudioTracks: 1,
      requireAudio: true,
      autoDownload: true,
      allowedTypes: ['hls'],
      allowedVideoCodecs: ['hevc', 'h264'],
      defaultVideoLanguage: 'deu',
      defaultAudioLanguages: ['deu', 'eng'],
      templatePresetId: 'bilingual-de-en',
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
  defaultVideoLanguage: '',
  defaultAudioLanguages: [],
  defaultMetadataComment: '',
  defaultThumbnailMode: 'none',
  defaultThumbnailSaveSidecar: false,
  defaultPresetId: 'bilingual-de-en',
  enableMetadataLookup: true,
  userPresets: [],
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
let activePresetId = 'bilingual-de-en';
let editingPresetDraft = structuredClone(BUILTIN_TEMPLATE_PRESETS[0]);
let activeBuilderKind = 'show'; // 'show' | 'movie'
let activeTemplateInput = null;
let exampleSamples = [...DEMO_TEMPLATE_SAMPLES];
let activeAcMenu = null;
let activeAcIndex = 0;

let userPlugins = [
  {
    id: 'example-catalog',
    name: 'Example Media Catalog',
    version: '1.0.0',
    description: 'Extracts seasons, episodes, hosters, resolutions, and languages from example.org pages.',
    matches: ['*://*.example.org/*', '*://example.org/*'],
    enabled: true,
    code: PLUGIN_STARTER_TEMPLATE,
    updatedAt: '2026-12-29T12:00:00.000Z',
  },
];
let enableBuiltinJsonLd = true;
let editingPluginId = null;

function allPresets() {
  return [...BUILTIN_TEMPLATE_PRESETS, ...(prefs.userPresets || [])];
}

function populateLangSelect(sel, selectedCode = '') {
  sel.innerHTML = '';
  const blank = document.createElement('option');
  blank.value = '';
  blank.textContent = formatLanguageOption(null);
  sel.appendChild(blank);
  for (const lang of LANGUAGES) {
    const o = document.createElement('option');
    o.value = lang.code;
    o.textContent = formatLanguageOption(lang);
    if (lang.code === selectedCode) o.selected = true;
    sel.appendChild(o);
  }
}

const LANG_BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));
const PRESET_VIDEO_CODECS = ['hevc', 'av1', 'h264', 'vp9', 'vp8', 'mpeg4'];
const PRESET_AUDIO_CODECS = ['eac3', 'ac3', 'aac', 'opus', 'flac', 'mp3', 'vorbis', 'dts'];
const PRESET_RESOLUTIONS = ['2160p', '1440p', '1080p', '720p', '540p', '480p', '360p', '240p'];

function formatLangChip(code) {
  const norm = normalizeIso639(code) || String(code || '').toLowerCase();
  const entry = LANG_BY_CODE.get(norm);
  return entry ? `${entry.flag} ${entry.code.toUpperCase()}` : String(code || '').toUpperCase();
}

function createChipPicker(containerId, {
  placeholder = 'None',
  selectPlaceholder = '+ Pick…',
  inputPlaceholder = '',
  suggestions = [], // array of string or { value, label }
  allowCustom = true,
  allowDuplicates = false,
  ordered = false,
  numbered = false,
  normalize = (v) => String(v || '').trim(),
  formatLabel = (v) => String(v || ''),
  onChange = null,
} = {}) {
  const root = document.getElementById(containerId);
  if (!root) {
    return { getValues: () => [], setValues: () => {}, setSuggestions: () => {}, focus: () => {} };
  }
  root.className = 'chip-picker';
  const listEl = document.createElement('div');
  listEl.className = 'chip-list';
  const ctrlEl = document.createElement('div');
  ctrlEl.className = 'chip-controls';

  let values = [];
  let suggestionItems = [];
  let selEl = null;
  let inpEl = null;

  const fireChange = () => {
    if (typeof onChange === 'function') onChange([...values]);
  };

  const addValue = (raw) => {
    const parts = String(raw || '').split(',').map((p) => normalize(p)).filter(Boolean);
    let added = false;
    for (const v of parts) {
      if (!allowDuplicates && values.includes(v)) continue;
      values.push(v);
      added = true;
    }
    if (added) {
      render();
      fireChange();
    }
    return added;
  };

  const rebuildSelect = () => {
    if (!selEl) return;
    selEl.innerHTML = '';
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = selectPlaceholder;
    selEl.appendChild(ph);
    for (const item of suggestionItems) {
      const val = typeof item === 'string' ? item : item.value;
      const lbl = typeof item === 'string' ? formatLabel(item) : item.label;
      if (!allowDuplicates && values.includes(val)) continue;
      const o = document.createElement('option');
      o.value = val;
      o.textContent = lbl;
      selEl.appendChild(o);
    }
    selEl.value = '';
  };

  const render = () => {
    listEl.innerHTML = '';
    if (values.length === 0) {
      const m = document.createElement('span');
      m.className = 'muted';
      m.style.fontSize = '11px';
      m.textContent = placeholder;
      listEl.appendChild(m);
    } else {
      values.forEach((v, idx) => {
        const pill = document.createElement('span');
        pill.className = 'chip-pill';
        if (numbered) {
          const num = document.createElement('span');
          num.className = 'chip-num';
          num.textContent = `#${idx + 1}`;
          pill.appendChild(num);
        }
        const txt = document.createElement('span');
        txt.textContent = formatLabel(v);
        pill.appendChild(txt);
        if (ordered && values.length > 1) {
          if (idx > 0) {
            const left = document.createElement('button');
            left.type = 'button';
            left.className = 'chip-act';
            left.textContent = '◀';
            left.title = 'Move earlier (higher priority)';
            left.onclick = () => {
              [values[idx - 1], values[idx]] = [values[idx], values[idx - 1]];
              render();
              fireChange();
            };
            pill.appendChild(left);
          }
          if (idx < values.length - 1) {
            const right = document.createElement('button');
            right.type = 'button';
            right.className = 'chip-act';
            right.textContent = '▶';
            right.title = 'Move later (lower priority)';
            right.onclick = () => {
              [values[idx + 1], values[idx]] = [values[idx], values[idx + 1]];
              render();
              fireChange();
            };
            pill.appendChild(right);
          }
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'chip-act chip-rm';
        rm.textContent = '×';
        rm.title = `Remove ${formatLabel(v)}`;
        rm.onclick = () => {
          values.splice(idx, 1);
          render();
          fireChange();
        };
        pill.appendChild(rm);
        listEl.appendChild(pill);
      });
    }
    rebuildSelect();
  };

  if (suggestions.length > 0 || !allowCustom) {
    selEl = document.createElement('select');
    selEl.setAttribute('aria-label', selectPlaceholder);
    selEl.onchange = () => {
      if (selEl.value) {
        addValue(selEl.value);
        selEl.value = '';
      }
    };
    ctrlEl.appendChild(selEl);
  }

  if (allowCustom) {
    inpEl = document.createElement('input');
    inpEl.type = 'text';
    inpEl.placeholder = inputPlaceholder || 'Add item…';
    inpEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        if (inpEl.value.trim()) {
          addValue(inpEl.value);
          inpEl.value = '';
        }
      } else if (e.key === 'Backspace' && !inpEl.value && values.length > 0) {
        values.pop();
        render();
        fireChange();
      }
    });
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn sm secondary';
    addBtn.textContent = '+';
    addBtn.title = 'Add';
    addBtn.onclick = () => {
      if (inpEl.value.trim()) {
        addValue(inpEl.value);
        inpEl.value = '';
      }
      inpEl.focus();
    };
    ctrlEl.append(inpEl, addBtn);
  }

  root.innerHTML = '';
  root.append(listEl, ctrlEl);
  suggestionItems = [...suggestions];
  render();

  return {
    getValues() {
      // Also flush any pending text typed into the input box so saving never drops an un-entered value
      if (inpEl?.value?.trim()) {
        addValue(inpEl.value);
        inpEl.value = '';
      }
      return [...values];
    },
    setValues(next = []) {
      values = [];
      for (const raw of (Array.isArray(next) ? next : [])) {
        const v = normalize(raw);
        if (!v) continue;
        if (!allowDuplicates && values.includes(v)) continue;
        values.push(v);
      }
      if (inpEl) inpEl.value = '';
      render();
    },
    setSuggestions(next = []) {
      suggestionItems = [...next];
      if (!selEl && suggestionItems.length > 0) {
        selEl = document.createElement('select');
        selEl.setAttribute('aria-label', selectPlaceholder);
        selEl.onchange = () => {
          if (selEl.value) {
            addValue(selEl.value);
            selEl.value = '';
          }
        };
        ctrlEl.prepend(selEl);
      }
      rebuildSelect();
    },
    focus() {
      (inpEl || selEl)?.focus();
    },
  };
}

const LANG_SUGGESTIONS = LANGUAGES.map((l) => ({ value: l.code, label: formatLanguageOption(l) }));

const chips = {
  dDomains: createChipPicker('d-domains-chips', {
    placeholder: 'Add one or more hosts (e.g. video.example.org, *.mirror.org)',
    selectPlaceholder: '+ Pick existing host…',
    inputPlaceholder: 'Type domain or *.wildcard + Enter…',
    allowCustom: true,
    normalize: (v) => normalizeHostPattern(v),
  }),
  dVcodecs: createChipPicker('d-vcodecs-chips', {
    placeholder: 'Any video codec',
    selectPlaceholder: '+ Video codec…',
    inputPlaceholder: 'Custom codec…',
    suggestions: PRESET_VIDEO_CODECS,
    allowCustom: true,
    normalize: (v) => String(v || '').trim().toLowerCase(),
    formatLabel: (v) => String(v || '').toUpperCase(),
  }),
  dAcodecs: createChipPicker('d-acodecs-chips', {
    placeholder: 'Any audio codec',
    selectPlaceholder: '+ Audio codec…',
    inputPlaceholder: 'Custom codec…',
    suggestions: PRESET_AUDIO_CODECS,
    allowCustom: true,
    normalize: (v) => String(v || '').trim().toLowerCase(),
    formatLabel: (v) => String(v || '').toUpperCase(),
  }),
  dPrefRes: createChipPicker('d-pref-res-chips', {
    placeholder: 'Inherit global resolution order',
    selectPlaceholder: '+ Resolution…',
    inputPlaceholder: 'e.g. 1080p',
    suggestions: PRESET_RESOLUTIONS,
    allowCustom: true,
    ordered: true,
    normalize: (v) => String(v || '').trim().toLowerCase(),
  }),
  dPrefAudio: createChipPicker('d-pref-audio-chips', {
    placeholder: 'Inherit global audio language order',
    selectPlaceholder: '+ Add language…',
    suggestions: LANG_SUGGESTIONS,
    allowCustom: false,
    ordered: true,
    normalize: (v) => normalizeIso639(v) || String(v || '').trim().toLowerCase(),
    formatLabel: formatLangChip,
  }),
  dDefaultAudioLangs: createChipPicker('d-default-audio-langs-chips', {
    placeholder: 'Inherit / detect from stream',
    selectPlaceholder: '+ Add track language…',
    suggestions: LANG_SUGGESTIONS,
    allowCustom: false,
    allowDuplicates: true,
    ordered: true,
    numbered: true,
    normalize: (v) => normalizeIso639(v) || String(v || '').trim().toLowerCase(),
    formatLabel: formatLangChip,
  }),
  tbBoundDomains: createChipPicker('tb-domain-bindings-chips', {
    placeholder: 'Global only (no specific domains bound)',
    selectPlaceholder: '+ Bind existing domain…',
    inputPlaceholder: 'Bind new domain or *.wildcard + Enter…',
    allowCustom: true,
    normalize: (v) => normalizeHostPattern(v),
    onChange: (nextDomains) => { void syncPresetDomainBindings(nextDomains); },
  }),
  prefRes: createChipPicker('pref-res-chips', {
    placeholder: 'Best available resolution',
    selectPlaceholder: '+ Resolution…',
    inputPlaceholder: 'e.g. 1080p',
    suggestions: PRESET_RESOLUTIONS,
    allowCustom: true,
    ordered: true,
    normalize: (v) => String(v || '').trim().toLowerCase(),
  }),
  prefAudio: createChipPicker('pref-audio-chips', {
    placeholder: 'Any audio language',
    selectPlaceholder: '+ Add language…',
    suggestions: LANG_SUGGESTIONS,
    allowCustom: false,
    ordered: true,
    normalize: (v) => normalizeIso639(v) || String(v || '').trim().toLowerCase(),
    formatLabel: formatLangChip,
  }),
  prefSubs: createChipPicker('pref-subs-chips', {
    placeholder: 'Any subtitle language',
    selectPlaceholder: '+ Add language…',
    suggestions: LANG_SUGGESTIONS,
    allowCustom: false,
    ordered: true,
    normalize: (v) => normalizeIso639(v) || String(v || '').trim().toLowerCase(),
    formatLabel: formatLangChip,
  }),
  prefDefaultAudioLangs: createChipPicker('pref-default-audio-langs-chips', {
    placeholder: 'None (detect from stream)',
    selectPlaceholder: '+ Add track language…',
    suggestions: LANG_SUGGESTIONS,
    allowCustom: false,
    allowDuplicates: true,
    ordered: true,
    numbered: true,
    normalize: (v) => normalizeIso639(v) || String(v || '').trim().toLowerCase(),
    formatLabel: formatLangChip,
  }),
};

function allKnownHostPatterns() {
  const out = new Set();
  for (const [k, r] of Object.entries(config.domains || {})) {
    for (const p of getRuleHostPatterns(k, r)) out.add(p);
  }
  return [...out].sort();
}

let suppressBindingSync = false;
async function syncPresetDomainBindings(nextDomains) {
  if (suppressBindingSync) return;
  const targetSet = new Set(nextDomains.map(normalizeHostPattern).filter(Boolean));
  // Remove activePresetId from rules whose hosts are no longer in targetSet
  for (const [k, r] of Object.entries(config.domains || {})) {
    if (!r || r.templatePresetId !== activePresetId) continue;
    const pats = getRuleHostPatterns(k, r);
    if (!pats.some((p) => targetSet.has(p))) {
      delete r.templatePresetId;
    }
  }
  // Bind every host in targetSet to activePresetId (reusing existing matching rule or creating a new one)
  for (const pat of targetSet) {
    let matchedKey = null;
    for (const [k, r] of Object.entries(config.domains || {})) {
      if (getRuleHostPatterns(k, r).includes(pat)) {
        matchedKey = k;
        break;
      }
    }
    if (matchedKey) {
      config.domains[matchedKey].templatePresetId = activePresetId;
    } else {
      config.domains[pat] = { enabled: true, templatePresetId: activePresetId };
    }
  }
  await persist(`Updated domain bindings for "${editingPresetDraft.name}".`);
}

function closeAutocomplete() {
  if (activeAcMenu) {
    activeAcMenu.remove();
    activeAcMenu = null;
  }
}

function insertTokenAtCursor(inp, tokenStr, replaceStart = null, replaceEnd = null) {
  if (!inp) return;
  const val = inp.value || '';
  const start = replaceStart !== null ? replaceStart : (inp.selectionStart ?? val.length);
  const end = replaceEnd !== null ? replaceEnd : (inp.selectionEnd ?? val.length);
  inp.value = val.slice(0, start) + tokenStr + val.slice(end);
  const nextPos = start + tokenStr.length;
  inp.focus();
  inp.setSelectionRange?.(nextPos, nextPos);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  closeAutocomplete();
}

function renderTokenHighlight(text, box) {
  if (!box) return;
  box.innerHTML = '';
  const parts = tokenizeTemplate(text || '');
  if (parts.length === 0) {
    const m = document.createElement('span');
    m.className = 'muted';
    m.textContent = '(empty)';
    box.appendChild(m);
    return;
  }
  for (const p of parts) {
    if (p.type === 'literal') {
      box.appendChild(document.createTextNode(p.raw));
    } else {
      const span = document.createElement('span');
      span.className = `tok tok-${p.category}`;
      span.textContent = p.raw;
      span.title = p.desc;
      box.appendChild(span);
    }
  }
}

function attachTemplateAutocomplete(inp) {
  if (!inp || inp.dataset.acBound) return;
  inp.dataset.acBound = '1';
  inp.addEventListener('focus', () => { activeTemplateInput = inp; });
  inp.addEventListener('input', () => {
    activeTemplateInput = inp;
    showAutocompleteFor(inp);
  });
  inp.addEventListener('keydown', (e) => {
    if (!activeAcMenu) return;
    const items = [...activeAcMenu.querySelectorAll('.ac-item')];
    if (items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeAcIndex = (activeAcIndex + 1) % items.length;
      items.forEach((el, i) => el.classList.toggle('active', i === activeAcIndex));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeAcIndex = (activeAcIndex - 1 + items.length) % items.length;
      items.forEach((el, i) => el.classList.toggle('active', i === activeAcIndex));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      items[activeAcIndex]?.click();
    } else if (e.key === 'Escape') {
      closeAutocomplete();
    }
  });
}

function getCurrentBuilderSampleCtx() {
  const sel = document.getElementById('tb-sample-select');
  const sample = exampleSamples.find((s) => s.id === sel?.value)
    || exampleSamples.find((s) => s.kind === activeBuilderKind)
    || exampleSamples[0];
  return sample ? { ...sample, kind: activeBuilderKind, container: prefs.defaultContainer || 'mkv' } : null;
}

function showAutocompleteFor(inp) {
  closeAutocomplete();
  const ac = getAutocompleteTokens(inp.value, inp.selectionStart ?? inp.value.length, getCurrentBuilderSampleCtx());
  if (!ac.active) return;
  const host = inp.closest('.tpl-input-wrap') || inp.parentElement;
  if (!host) return;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

  const menu = document.createElement('div');
  menu.className = 'ac-menu';
  activeAcIndex = 0;
  ac.items.slice(0, 12).forEach((t, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ac-item${idx === 0 ? ' active' : ''}`;
    btn.title = `${t.desc} — Example: ${t.example}`;
    const tok = document.createElement('span');
    tok.className = `tok tok-${t.category}`;
    tok.textContent = t.token;
    const desc = document.createElement('span');
    desc.className = 'ac-desc';
    desc.textContent = t.desc;
    const ex = document.createElement('span');
    ex.className = 'ac-ex';
    ex.textContent = t.example;
    btn.append(tok, desc, ex);
    btn.onmousedown = (ev) => {
      ev.preventDefault();
      insertTokenAtCursor(inp, t.token, ac.replaceStart, ac.replaceEnd);
    };
    menu.appendChild(btn);
  });
  host.appendChild(menu);
  activeAcMenu = menu;
}

document.addEventListener('click', (e) => {
  if (activeAcMenu && !activeAcMenu.contains(e.target) && e.target !== activeTemplateInput) {
    closeAutocomplete();
  }
});

function renderTokenPalette() {
  const box = document.getElementById('tb-token-palette');
  if (!box) return;
  box.innerHTML = '';
  for (const t of TEMPLATE_TOKENS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `tok-chip tok-${t.category}`;
    chip.textContent = t.token;
    chip.title = `${t.desc}\nExample: ${t.example}`;
    chip.onclick = () => {
      const target = activeTemplateInput || document.getElementById('tb-filename');
      insertTokenAtCursor(target, t.token);
    };
    box.appendChild(chip);
  }
}

function renderPresetSelectors() {
  const all = allPresets();
  const tbSel = document.getElementById('tb-preset-select');
  if (tbSel) {
    tbSel.innerHTML = '';
    for (const p of all) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.builtin ? `${p.name} (built-in)` : `${p.name} (user preset)`;
      if (p.id === activePresetId) o.selected = true;
      tbSel.appendChild(o);
    }
  }
  const dSel = document.getElementById('d-preset');
  if (dSel) {
    const curVal = dSel.value;
    dSel.innerHTML = '<option value="">Inherit global preset</option>';
    for (const p of all) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.builtin ? `${p.name} (built-in)` : `${p.name} (user)`;
      dSel.appendChild(o);
    }
    dSel.value = curVal;
  }
  const currentPreset = resolvePresetById(activePresetId, prefs.userPresets || []);
  const delBtn = document.getElementById('tb-delete-preset-btn');
  if (delBtn) delBtn.disabled = Boolean(currentPreset.builtin);
  const saveBtn = document.getElementById('tb-save-preset-btn');
  if (saveBtn) saveBtn.textContent = currentPreset.builtin ? 'Save as user copy' : 'Save preset';
  const defCb = document.getElementById('tb-set-default');
  if (defCb) defCb.checked = prefs.defaultPresetId === activePresetId;
  renderDomainBindingsForActivePreset();
}

function renderDomainBindingsForActivePreset() {
  const known = allKnownHostPatterns();
  chips.tbBoundDomains.setSuggestions(known);
  chips.dDomains.setSuggestions(known);
  const bound = [];
  for (const [k, r] of Object.entries(config.domains || {})) {
    if (r && r.templatePresetId === activePresetId) {
      for (const p of getRuleHostPatterns(k, r)) {
        if (!bound.includes(p)) bound.push(p);
      }
    }
  }
  suppressBindingSync = true;
  chips.tbBoundDomains.setValues(bound);
  suppressBindingSync = false;
}

function renderStreamRuleList(boxId, rules, kindField) {
  const box = document.getElementById(boxId);
  if (!box) return;
  box.innerHTML = '';
  rules.forEach((r, idx) => {
    const row = document.createElement('div');
    row.className = 'stream-rule-row';
    const num = document.createElement('span');
    num.className = 'badge muted';
    num.textContent = `#${idx + 1}`;
    const langSel = document.createElement('select');
    langSel.className = 'lang-select';
    langSel.style.marginLeft = '0';
    populateLangSelect(langSel, r.language || '');
    langSel.onchange = () => {
      rules[idx].language = langSel.value;
      renderBuilderPreview();
    };
    const wrap = document.createElement('div');
    wrap.className = 'tpl-input-wrap';
    wrap.style.flex = '1';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.value = r.title || '';
    inp.placeholder = kindField === 'audio' ? '{ger-episodename} or {ger-name}' : '{ger-name} (DE)';
    inp.oninput = () => {
      rules[idx].title = inp.value;
      renderBuilderPreview();
    };
    attachTemplateAutocomplete(inp);
    wrap.appendChild(inp);

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn sm danger';
    rm.textContent = '×';
    rm.title = 'Remove track rule';
    rm.onclick = () => {
      rules.splice(idx, 1);
      renderStreamRuleList(boxId, rules, kindField);
      renderBuilderPreview();
    };
    row.append(num, langSel, wrap, rm);
    box.appendChild(row);
  });
  if (rules.length === 0) {
    const m = document.createElement('div');
    m.className = 'muted';
    m.textContent = 'No per-track naming rules yet (keeps detected names).';
    box.appendChild(m);
  }
}

function renderSampleSelector() {
  const sel = document.getElementById('tb-sample-select');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = '';
  for (const s of exampleSamples) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.label;
    sel.appendChild(o);
  }
  if (prev && exampleSamples.some((s) => s.id === prev)) {
    sel.value = prev;
  } else {
    const matchKind = exampleSamples.find((s) => s.kind === activeBuilderKind);
    if (matchKind) sel.value = matchKind.id;
  }
}

function renderBuilderPreview() {
  const branch = editingPresetDraft[activeBuilderKind];
  renderTokenHighlight(branch.filename, document.getElementById('tb-filename-hl'));
  renderTokenHighlight(branch.containerTitle, document.getElementById('tb-container-title-hl'));
  renderTokenHighlight(branch.videoTitle, document.getElementById('tb-video-title-hl'));

  const sel = document.getElementById('tb-sample-select');
  const sample = exampleSamples.find((s) => s.id === sel?.value)
    || exampleSamples.find((s) => s.kind === activeBuilderKind)
    || exampleSamples[0];
  const sampleCtx = { ...sample, kind: activeBuilderKind, container: prefs.defaultContainer || 'mkv' };
  const applied = applyMediaPreset(editingPresetDraft, sampleCtx, {
    audioCount: Math.max(2, branch.audioRules.length),
    subtitleCount: Math.max(1, branch.subtitleRules.length),
  });
  const ext = sampleCtx.container || 'mkv';
  const grid = document.getElementById('tb-live-preview');
  if (!grid) return;
  grid.innerHTML = '';
  const addRow = (k, v) => {
    const dk = document.createElement('div');
    dk.className = 'pk';
    dk.textContent = k;
    const dv = document.createElement('div');
    dv.className = 'pv';
    dv.textContent = v || '(empty)';
    grid.append(dk, dv);
  };
  addRow('Output file', `${applied.filename}.${ext}`);
  addRow('Container title', applied.containerTitle);
  addRow('Video stream', `${applied.videoLanguage ? `[${applied.videoLanguage.toUpperCase()}] ` : ''}${applied.videoTitle || '(clean/empty)'}`);
  applied.audioTracks.forEach((a, i) => {
    if (a.language || a.title) {
      addRow(`Audio #${i + 1}`, `${a.language ? `[${a.language.toUpperCase()}] ` : ''}${a.title || '(default)'}`);
    }
  });
  applied.subtitleTracks.forEach((s, i) => {
    if (s.language || s.title) {
      addRow(`Subtitle #${i + 1}`, `${s.language ? `[${s.language.toUpperCase()}] ` : ''}${s.title || '(default)'}`);
    }
  });
}

function loadBuilderFromPreset(presetId) {
  activePresetId = presetId;
  editingPresetDraft = structuredClone(resolvePresetById(presetId, prefs.userPresets || []));
  renderPresetSelectors();
  loadBuilderKind(activeBuilderKind);
}

function loadBuilderKind(kind) {
  activeBuilderKind = kind === 'movie' ? 'movie' : 'show';
  for (const b of document.querySelectorAll('#tb-kind-tabs button')) {
    b.classList.toggle('active', b.dataset.tbKind === activeBuilderKind);
  }
  const branch = editingPresetDraft[activeBuilderKind];
  document.getElementById('tb-filename').value = branch.filename || '';
  document.getElementById('tb-container-title').value = branch.containerTitle || '';
  document.getElementById('tb-video-title').value = branch.videoTitle || '';
  populateLangSelect(document.getElementById('tb-video-lang'), branch.videoLanguage || '');
  renderStreamRuleList('tb-audio-rules', branch.audioRules, 'audio');
  renderStreamRuleList('tb-sub-rules', branch.subtitleRules, 'sub');
  renderSampleSelector();
  renderBuilderPreview();
}

function setStatus(msg) {
  const el = document.getElementById('status');
  if (el) el.textContent = msg || '';
}

function switchPane(paneId) {
  for (const btn of document.querySelectorAll('.tabs button[data-pane]')) {
    const active = btn.dataset.pane === paneId;
    btn.classList.toggle('active', active);
    const pane = document.getElementById(btn.dataset.pane);
    if (pane) pane.classList.toggle('hidden', !active);
  }
  if (paneId === 'pane-backup') {
    void refreshExportPreview();
  }
}

for (const btn of document.querySelectorAll('.tabs button[data-pane]')) {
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

  const hostList = getRuleHostPatterns(pattern, rule);
  document.getElementById('editor-title').textContent = isExisting
    ? `Editing: ${hostList.join(', ') || pattern}`
    : (hostList.length ? `New Rule: ${hostList.join(', ')}` : 'New Domain Rule');
  const badge = document.getElementById('editor-badge');
  if (badge) {
    badge.textContent = isExisting ? (rule.enabled === false ? 'Muted' : (hostList.length > 1 ? `Shared (${hostList.length} hosts)` : 'Saved')) : 'New';
    badge.className = `badge ${isExisting ? (rule.enabled === false ? 'drm' : 'mp4') : 'muted'}`;
  }
  document.getElementById('editor-clone-btn').disabled = !isExisting;

  chips.dDomains.setSuggestions(allKnownHostPatterns());
  chips.dDomains.setValues(hostList);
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
  document.getElementById('d-preset').value = rule.templatePresetId || '';
  document.getElementById('d-filename-tpl').value = rule.filenameTemplate || '';
  chips.dVcodecs.setValues(rule.allowedVideoCodecs || []);
  chips.dAcodecs.setValues(rule.allowedAudioCodecs || []);
  document.getElementById('d-min-bitrate').value = rule.minBitrateKbps ? String(rule.minBitrateKbps) : '';
  document.getElementById('d-min-channels').value = rule.minAudioChannels ? String(rule.minAudioChannels) : '';
  chips.dPrefRes.setValues(rule.preferredResolutions || []);
  chips.dPrefAudio.setValues(rule.preferredAudioLanguages || []);
  populateLangSelect(document.getElementById('d-default-video-lang'), rule.defaultVideoLanguage || '');
  chips.dDefaultAudioLangs.setValues(rule.defaultAudioLanguages || []);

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
    ? entries.filter(([pat, rule]) => getRuleHostPatterns(pat, rule).some((h) => h.includes(q)))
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
    const hostPats = getRuleHostPatterns(pattern, rule);
    const chipCell = document.createElement('div');
    chipCell.className = 'domain-chip-cell';
    for (const h of hostPats) {
      const tag = document.createElement('span');
      tag.className = 'domain-chip-tag';
      tag.textContent = h;
      chipCell.appendChild(tag);
    }
    tdDom.appendChild(chipCell);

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
  populateLangSelect(document.getElementById('pref-default-video-lang'), prefs.defaultVideoLanguage || '');
  chips.prefDefaultAudioLangs.setValues(prefs.defaultAudioLanguages || []);
  document.getElementById('pref-thumb-mode').value = prefs.defaultThumbnailMode || 'none';
  document.getElementById('pref-thumb-sidecar').checked = Boolean(prefs.defaultThumbnailSaveSidecar);
  document.getElementById('pref-meta-lookup').checked = prefs.enableMetadataLookup !== false;
  document.getElementById('pref-conn-job').value = String(prefs.connections ?? 'auto');
  document.getElementById('pref-conn-host').value = String(prefs.maxConnectionsPerHost ?? 'auto');
  document.getElementById('pref-max-jobs').value = String(prefs.maxConcurrentJobs ?? 3);
  document.getElementById('pref-ua-mode').value = prefs.userAgentMode || 'browser';
  document.getElementById('pref-custom-ua').value = prefs.customUserAgent || '';
  chips.prefRes.setValues(prefs.preferredResolutions || []);
  chips.prefAudio.setValues(prefs.preferredAudioLanguages || []);
  chips.prefSubs.setValues(prefs.preferredSubtitleLanguages || []);
  renderTokenPalette();
  renderPresetSelectors();
  loadBuilderFromPreset(activePresetId || prefs.defaultPresetId || 'bilingual-de-en');
  updateTemplatePreview();

  const keys = Object.keys(config.domains || {});
  if (selectedDomainKey && !config.domains?.[selectedDomainKey]) {
    selectedDomainKey = keys[0] || null;
  } else if (selectedDomainKey === null && keys.length > 0 && chips.dDomains.getValues().length === 0) {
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
  const tab = (qs.get('tab') || '').trim().toLowerCase();
  if (tab === 'prefs' || tab === 'templates') switchPane('pane-prefs');
  else if (tab === 'global') switchPane('pane-global');
  else if (tab === 'plugins') switchPane('pane-plugins');
  else if (tab === 'backup') switchPane('pane-backup');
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
    const matchedKey = resolved.matchedRuleKey || resolved.matchedPattern;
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
  chips.dDomains.focus();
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

// Save domain rule (supports multi-domain shared rules & renaming cleanly)
document.getElementById('save-domain-btn').addEventListener('click', async () => {
  const hostList = chips.dDomains.getValues();
  if (hostList.length === 0) {
    setStatus('Add at least one domain or wildcard (e.g. video.example.org or *.example.org).');
    chips.dDomains.focus();
    return;
  }
  const pattern = hostList[0];
  const audioFields = readAudioFields('d');
  const rule = {
    enabled: document.getElementById('d-enabled').checked,
    requireVideo: document.getElementById('d-req-video').checked,
    autoDownload: document.getElementById('d-auto-download').checked,
    ...audioFields,
  };
  if (hostList.length > 1) rule.domains = hostList;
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
  const dRes = chips.dPrefRes.getValues();
  if (dRes.length > 0) rule.preferredResolutions = dRes;
  const dAud = chips.dPrefAudio.getValues();
  if (dAud.length > 0) rule.preferredAudioLanguages = dAud;
  const dDefVLang = document.getElementById('d-default-video-lang').value.trim();
  if (dDefVLang) rule.defaultVideoLanguage = dDefVLang;
  const dDefALangs = chips.dDefaultAudioLangs.getValues();
  if (dDefALangs.length > 0) rule.defaultAudioLanguages = dDefALangs;
  const dPreset = document.getElementById('d-preset').value;
  if (dPreset) rule.templatePresetId = dPreset;
  const dFnTpl = document.getElementById('d-filename-tpl').value.trim();
  if (dFnTpl) rule.filenameTemplate = dFnTpl;
  const dVc = chips.dVcodecs.getValues();
  if (dVc.length > 0) rule.allowedVideoCodecs = dVc;
  const dAc = chips.dAcodecs.getValues();
  if (dAc.length > 0) rule.allowedAudioCodecs = dAc;
  const dBr = document.getElementById('d-min-bitrate').value.trim();
  if (dBr !== '') rule.minBitrateKbps = Math.max(0, parseInt(dBr, 10) || 0);
  const dCh = document.getElementById('d-min-channels').value.trim();
  if (dCh !== '') rule.minAudioChannels = Math.max(0, parseInt(dCh, 10) || 0);

  if (selectedDomainKey && selectedDomainKey !== pattern && config.domains?.[selectedDomainKey]) {
    delete config.domains[selectedDomainKey];
  }
  config.domains[pattern] = rule;
  selectedDomainKey = pattern;
  document.getElementById('draft-banner').textContent = '';
  await persist(`Saved rule for ${hostList.join(', ')}.`);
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

// Interactive Template Builder wiring
for (const b of document.querySelectorAll('#tb-kind-tabs button')) {
  b.addEventListener('click', () => loadBuilderKind(b.dataset.tbKind));
}
for (const id of ['tb-filename', 'tb-container-title', 'tb-video-title', 'pref-template', 'd-filename-tpl']) {
  attachTemplateAutocomplete(document.getElementById(id));
}
document.getElementById('tb-filename').addEventListener('input', (e) => {
  editingPresetDraft[activeBuilderKind].filename = e.target.value;
  renderBuilderPreview();
});
document.getElementById('tb-container-title').addEventListener('input', (e) => {
  editingPresetDraft[activeBuilderKind].containerTitle = e.target.value;
  renderBuilderPreview();
});
document.getElementById('tb-video-title').addEventListener('input', (e) => {
  editingPresetDraft[activeBuilderKind].videoTitle = e.target.value;
  renderBuilderPreview();
});
document.getElementById('tb-video-lang').addEventListener('change', (e) => {
  editingPresetDraft[activeBuilderKind].videoLanguage = e.target.value;
  renderBuilderPreview();
});
document.getElementById('tb-add-audio').addEventListener('click', () => {
  editingPresetDraft[activeBuilderKind].audioRules.push({
    language: 'eng',
    title: activeBuilderKind === 'show' ? '{eng-episodename}' : '{eng-name}',
  });
  renderStreamRuleList('tb-audio-rules', editingPresetDraft[activeBuilderKind].audioRules, 'audio');
  renderBuilderPreview();
});
document.getElementById('tb-add-sub').addEventListener('click', () => {
  editingPresetDraft[activeBuilderKind].subtitleRules.push({
    language: 'eng',
    title: activeBuilderKind === 'show' ? '{eng-episodename} (EN)' : '{eng-name} (EN)',
  });
  renderStreamRuleList('tb-sub-rules', editingPresetDraft[activeBuilderKind].subtitleRules, 'sub');
  renderBuilderPreview();
});
document.getElementById('tb-preset-select').addEventListener('change', (e) => {
  loadBuilderFromPreset(e.target.value);
});
document.getElementById('tb-sample-select').addEventListener('change', renderBuilderPreview);

async function persistUserPresets(msg) {
  if (api) {
    await api.runtime.sendMessage({
      type: 'saveSettings',
      settings: {
        userPresets: prefs.userPresets,
        defaultPresetId: prefs.defaultPresetId,
        enableMetadataLookup: prefs.enableMetadataLookup,
      },
    });
  }
  renderPresetSelectors();
  setStatus(msg);
}

document.getElementById('tb-set-default').addEventListener('change', async (e) => {
  prefs.defaultPresetId = e.target.checked ? activePresetId : '';
  await persistUserPresets(e.target.checked ? `Set "${editingPresetDraft.name}" as global default preset.` : 'Cleared global default preset.');
});

document.getElementById('tb-clone-preset-btn').addEventListener('click', () => {
  document.getElementById('tb-save-as-bar').classList.remove('hidden');
  const inp = document.getElementById('tb-new-preset-name');
  inp.value = `${editingPresetDraft.name} (Copy)`;
  inp.focus();
  inp.select();
});
document.getElementById('tb-save-as-cancel').addEventListener('click', () => {
  document.getElementById('tb-save-as-bar').classList.add('hidden');
});
document.getElementById('tb-save-as-confirm').addEventListener('click', async () => {
  const name = document.getElementById('tb-new-preset-name').value.trim();
  if (!name) return;
  const id = `user-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now().toString(36)}`;
  const copy = { ...structuredClone(editingPresetDraft), id, name, builtin: false };
  prefs.userPresets = [...(prefs.userPresets || []).filter((p) => p.id !== id), copy];
  activePresetId = id;
  editingPresetDraft = structuredClone(copy);
  if (!prefs.defaultPresetId || document.getElementById('tb-set-default')?.checked) {
    prefs.defaultPresetId = id;
  }
  document.getElementById('tb-save-as-bar').classList.add('hidden');
  await persistUserPresets(`Created user preset "${name}"${prefs.defaultPresetId === id ? ' and set as global default' : ''}.`);
});
document.getElementById('tb-save-preset-btn').addEventListener('click', async () => {
  const existing = resolvePresetById(activePresetId, prefs.userPresets || []);
  if (existing.builtin) {
    document.getElementById('tb-clone-preset-btn').click();
    return;
  }
  const updated = { ...structuredClone(editingPresetDraft), builtin: false };
  prefs.userPresets = (prefs.userPresets || []).map((p) => (p.id === updated.id ? updated : p));
  await persistUserPresets(`Saved changes to preset "${updated.name}".`);
});
document.getElementById('tb-delete-preset-btn').addEventListener('click', async () => {
  const existing = resolvePresetById(activePresetId, prefs.userPresets || []);
  if (existing.builtin) return;
  prefs.userPresets = (prefs.userPresets || []).filter((p) => p.id !== existing.id);
  if (prefs.defaultPresetId === existing.id) prefs.defaultPresetId = '';
  loadBuilderFromPreset(BUILTIN_TEMPLATE_PRESETS[0].id);
  await persistUserPresets(`Deleted user preset "${existing.name}".`);
});

// Save template & track preferences
document.getElementById('pref-template').addEventListener('input', updateTemplatePreview);
document.getElementById('pref-clean').addEventListener('change', updateTemplatePreview);
document.getElementById('pref-container').addEventListener('change', updateTemplatePreview);

document.getElementById('save-prefs').addEventListener('click', async () => {
  const existingPreset = resolvePresetById(activePresetId, prefs.userPresets || []);
  if (existingPreset && !existingPreset.builtin && editingPresetDraft?.id === existingPreset.id) {
    const flushed = { ...structuredClone(editingPresetDraft), builtin: false };
    prefs.userPresets = (prefs.userPresets || []).map((p) => (p.id === flushed.id ? flushed : p));
  }
  if (document.getElementById('tb-set-default')?.checked && activePresetId) {
    prefs.defaultPresetId = activePresetId;
  }
  const parseConn = (id) => {
    const s = document.getElementById(id).value.trim().toLowerCase();
    if (!s || s === 'auto') return 'auto';
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? Math.max(1, Math.min(128, n)) : 'auto';
  };
  prefs = {
    ...prefs,
    defaultContainer: document.getElementById('pref-container').value || 'mkv',
    filenameTemplate: document.getElementById('pref-template').value.trim() || '{title}',
    cleanTitle: document.getElementById('pref-clean').checked,
    stripMetadata: document.getElementById('pref-strip-meta').checked,
    embedSourceUrl: document.getElementById('pref-embed-url').checked,
    defaultVideoTitle: document.getElementById('pref-video-title').value.trim(),
    defaultVideoLanguage: document.getElementById('pref-default-video-lang').value.trim(),
    defaultAudioLanguages: chips.prefDefaultAudioLangs.getValues(),
    defaultMetadataComment: document.getElementById('pref-meta-comment').value.trim(),
    defaultThumbnailMode: document.getElementById('pref-thumb-mode').value || 'none',
    defaultThumbnailSaveSidecar: document.getElementById('pref-thumb-sidecar').checked,
    enableMetadataLookup: document.getElementById('pref-meta-lookup').checked,
    connections: parseConn('pref-conn-job'),
    maxConnectionsPerHost: parseConn('pref-conn-host'),
    maxConcurrentJobs: Math.max(1, Math.min(8, parseInt(document.getElementById('pref-max-jobs').value, 10) || 3)),
    userAgentMode: document.getElementById('pref-ua-mode').value || 'browser',
    customUserAgent: document.getElementById('pref-custom-ua').value.trim(),
    preferredResolutions: chips.prefRes.getValues(),
    preferredAudioLanguages: chips.prefAudio.getValues(),
    preferredSubtitleLanguages: chips.prefSubs.getValues(),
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
        defaultVideoLanguage: prefs.defaultVideoLanguage,
        defaultAudioLanguages: prefs.defaultAudioLanguages,
        defaultMetadataComment: prefs.defaultMetadataComment,
        defaultThumbnailMode: prefs.defaultThumbnailMode,
        defaultThumbnailSaveSidecar: prefs.defaultThumbnailSaveSidecar,
        defaultPresetId: prefs.defaultPresetId,
        enableMetadataLookup: prefs.enableMetadataLookup,
        userPresets: prefs.userPresets,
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

// Settings Backup & Import
let cachedExportJson = '';

function normalizeLoadedSettings(s) {
  return {
    defaultContainer: s.defaultContainer || 'mkv',
    filenameTemplate: s.filenameTemplate || '{title}',
    cleanTitle: s.cleanTitle !== false,
    stripMetadata: s.stripMetadata !== false,
    embedSourceUrl: s.embedSourceUrl !== false,
    defaultVideoTitle: s.defaultVideoTitle || '',
    defaultVideoLanguage: s.defaultVideoLanguage || '',
    defaultAudioLanguages: Array.isArray(s.defaultAudioLanguages) ? s.defaultAudioLanguages : [],
    defaultMetadataComment: s.defaultMetadataComment || '',
    defaultThumbnailMode: s.defaultThumbnailMode || 'none',
    defaultThumbnailSaveSidecar: Boolean(s.defaultThumbnailSaveSidecar),
    defaultPresetId: s.defaultPresetId || '',
    enableMetadataLookup: s.enableMetadataLookup !== false,
    userPresets: Array.isArray(s.userPresets) ? s.userPresets : [],
    connections: s.connections ?? 'auto',
    maxConnectionsPerHost: s.maxConnectionsPerHost ?? 'auto',
    maxConcurrentJobs: s.maxConcurrentJobs ?? 3,
    userAgentMode: s.userAgentMode || 'browser',
    customUserAgent: s.customUserAgent || '',
    preferredResolutions: s.preferences?.preferredResolutions || s.preferredResolutions || ['2160p', '1080p', '720p', '480p'],
    preferredAudioLanguages: s.preferences?.preferredAudioLanguages || s.preferredAudioLanguages || ['deu', 'eng'],
    preferredSubtitleLanguages: s.preferences?.preferredSubtitleLanguages || s.preferredSubtitleLanguages || ['deu', 'eng'],
  };
}

function buildDemoBackup() {
  return exportBackupPayload({
    settings: {
      ...prefs,
      preferences: {
        preferredResolutions: prefs.preferredResolutions,
        preferredAudioLanguages: prefs.preferredAudioLanguages,
        preferredSubtitleLanguages: prefs.preferredSubtitleLanguages,
        selectAllPreferredAudio: true,
        selectAllPreferredSubtitles: true,
      },
    },
    filterConfig: config,
    companionSettings: {
      maxConcurrentJobs: prefs.maxConcurrentJobs,
      maxConnectionsPerJob: prefs.connections,
      maxConnectionsPerHost: prefs.maxConnectionsPerHost,
      hostLimits: {},
    },
  });
}

async function fetchBackupObject() {
  if (api) {
    const res = await api.runtime.sendMessage({ type: 'exportBackup' });
    if (res?.ok && res.backup) return res.backup;
  }
  return buildDemoBackup();
}

async function refreshExportPreview() {
  const out = document.getElementById('bk-export-text');
  const sum = document.getElementById('bk-export-summary');
  if (!out || !sum) return;
  try {
    const backup = await fetchBackupObject();
    cachedExportJson = `${JSON.stringify(backup, null, 2)}\n`;
    out.value = cachedExportJson;
    const domCount = Object.keys(backup.filterConfig?.domains || {}).length;
    const presetCount = (backup.settings?.userPresets || []).length;
    const hostCount = Object.keys(backup.companion?.hostLimits || {}).length;
  const plugCount = Array.isArray(backup?.settings?.userPlugins) ? backup.settings.userPlugins.length : 0;
  sum.textContent = `Includes ${domCount} domain rule${domCount === 1 ? '' : 's'}, ${presetCount} custom preset${presetCount === 1 ? '' : 's'}, ${plugCount} user plugin${plugCount === 1 ? '' : 's'}, ${hostCount} hoster limit${hostCount === 1 ? '' : 's'}, global filter defaults, and extension preferences.`;
  } catch (err) {
    sum.textContent = `Could not generate backup preview: ${err?.message || err}`;
  }
}

function validateImportText() {
  const txt = document.getElementById('bk-import-text')?.value || '';
  const prev = document.getElementById('bk-import-preview');
  const applyBtn = document.getElementById('bk-apply-btn');
  if (!prev || !applyBtn) return null;
  if (!txt.trim()) {
    prev.textContent = 'Paste or load a backup JSON to validate before importing.';
    prev.style.color = '';
    applyBtn.disabled = true;
    return null;
  }
  const parsed = parseBackupPayload(txt);
  if (!parsed.ok) {
    prev.textContent = `Invalid backup: ${parsed.error}`;
    prev.style.color = 'var(--danger)';
    applyBtn.disabled = true;
    return null;
  }
  const s = parsed.summary;
  const bits = [
    `${s.domainCount} domain rule${s.domainCount === 1 ? '' : 's'}`,
    `${s.userPresetCount} custom preset${s.userPresetCount === 1 ? '' : 's'}`,
  ];
  if (s.userPluginCount > 0) bits.push(`${s.userPluginCount} user plugin${s.userPluginCount === 1 ? '' : 's'}`);
  if (s.hostLimitCount > 0) bits.push(`${s.hostLimitCount} hoster limit${s.hostLimitCount === 1 ? '' : 's'}`);
  if (s.hasGlobalFilter) bits.push('global filter defaults');
  if (s.hasSettings) bits.push('extension preferences');
  const stamp = s.exportedAt ? ` (exported ${s.exportedAt.slice(0, 10)})` : '';
  prev.textContent = `Valid backup${stamp}: ${bits.join(', ')}.`;
  prev.style.color = 'var(--ok)';
  applyBtn.disabled = false;
  return parsed;
}

document.getElementById('bk-refresh-btn')?.addEventListener('click', () => {
  void refreshExportPreview();
});

document.getElementById('bk-download-btn')?.addEventListener('click', async () => {
  const backup = await fetchBackupObject();
  const json = `${JSON.stringify(backup, null, 2)}\n`;
  cachedExportJson = json;
  const out = document.getElementById('bk-export-text');
  if (out) out.value = json;
  const datePart = new Date().toISOString().slice(0, 10);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `streamcatch-backup-${datePart}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`Downloaded streamcatch-backup-${datePart}.json.`);
});

document.getElementById('bk-copy-btn')?.addEventListener('click', async () => {
  if (!cachedExportJson) await refreshExportPreview();
  const btn = document.getElementById('bk-copy-btn');
  const toast = document.getElementById('bk-copy-toast');
  try {
    await navigator.clipboard.writeText(cachedExportJson);
  } catch {
    const out = document.getElementById('bk-export-text');
    if (out) {
      out.select();
      document.execCommand?.('copy');
    }
  }
  btn?.classList.add('copied');
  toast?.classList.add('show');
  setTimeout(() => {
    btn?.classList.remove('copied');
    toast?.classList.remove('show');
  }, 1800);
  setStatus('Copied settings backup JSON to clipboard.');
});

document.getElementById('bk-file-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const area = document.getElementById('bk-import-text');
    if (area) area.value = text;
    validateImportText();
  } catch (err) {
    setStatus(`Failed to read file: ${err?.message || err}`);
  }
});

document.getElementById('bk-import-text')?.addEventListener('input', validateImportText);

document.getElementById('bk-clear-btn')?.addEventListener('click', () => {
  const area = document.getElementById('bk-import-text');
  const fi = document.getElementById('bk-file-input');
  if (area) area.value = '';
  if (fi) fi.value = '';
  validateImportText();
});

document.getElementById('bk-apply-btn')?.addEventListener('click', async () => {
  const parsed = validateImportText();
  if (!parsed) return;
  const mode = document.querySelector('input[name="bk-mode"]:checked')?.value === 'replace' ? 'replace' : 'merge';
  const raw = document.getElementById('bk-import-text').value;
  if (api) {
    const res = await api.runtime.sendMessage({ type: 'importBackup', payload: raw, mode });
    if (!res?.ok) {
      setStatus(`Import failed: ${res?.error || 'unknown error'}`);
      return;
    }
    if (res.filterConfig) config = res.filterConfig;
    if (res.settings) {
      prefs = normalizeLoadedSettings(res.settings);
      activePresetId = prefs.defaultPresetId || 'bilingual-de-en';
    }
    renderAll();
    if (!selectedDomainKey) loadDomainRuleIntoForm('', {}, '');
    await refreshExportPreview();
    const compNote = res.companionSynced ? ' Companion limits synced.' : '';
    setStatus(`Imported backup (${mode}): ${res.summary.domainCount} domain rules, ${res.summary.userPresetCount} custom presets.${compNote}`);
  } else {
    const applied = applyBackup({
      currentSettings: prefs,
      currentFilterConfig: config,
      backup: parsed.backup,
      mode,
    });
    config = applied.filterConfig;
    prefs = normalizeLoadedSettings(applied.settings);
    activePresetId = prefs.defaultPresetId || 'bilingual-de-en';
    renderAll();
    if (!selectedDomainKey) loadDomainRuleIntoForm('', {}, '');
    await refreshExportPreview();
    setStatus(`Imported backup (${mode}) in preview mode: ${parsed.summary.domainCount} domain rules, ${parsed.summary.userPresetCount} custom presets.`);
  }
});

// ---- User Site Plugins Manager ----
const SAMPLE_TEST_HTML = `<!doctype html><html><head><meta property="og:image" content="https://media.example.org/poster.jpg"></head><body>
  <h1>Northern Lights</h1>
  <a data-season="1" data-episode="1" data-title="First Light" data-stream="/streams/s01e01.m3u8" href="/watch/s01e01">S01E01</a>
  <a data-season="1" data-episode="2" data-title="Polar Night" data-stream="/streams/s01e02.m3u8" href="/watch/s01e02">S01E02</a>
</body></html>`;

function updatePluginMetaPreview() {
  const code = document.getElementById('pl-code')?.value || '';
  const bar = document.getElementById('pl-meta-bar');
  if (!bar) return;
  const meta = extractPluginMetadata(code);
  bar.innerHTML = '';
  if (!meta.ok) {
    const err = document.createElement('span');
    err.style.color = 'var(--danger)';
    err.textContent = meta.error;
    bar.appendChild(err);
    return;
  }
  const addChip = (text, cls = 'badge muted') => {
    const s = document.createElement('span');
    s.className = cls;
    s.textContent = text;
    bar.appendChild(s);
  };
  addChip(`id: ${meta.id}`);
  addChip(`v${meta.version}`);
  addChip(`discover()`, 'badge mp4');
  if (meta.hasResolve) addChip(`resolve()`, 'badge mp4');
  for (const m of meta.matches.slice(0, 4)) addChip(m, 'domain-chip-tag');
}

function loadPluginIntoEditor(plugin) {
  const titleEl = document.getElementById('pl-editor-title');
  const badgeEl = document.getElementById('pl-editor-badge');
  const codeEl = document.getElementById('pl-code');
  if (!codeEl) return;
  if (!plugin) {
    editingPluginId = null;
    if (titleEl) titleEl.textContent = 'New Site Plugin';
    if (badgeEl) { badgeEl.textContent = 'Draft'; badgeEl.className = 'badge muted'; }
    codeEl.value = PLUGIN_STARTER_TEMPLATE;
  } else {
    editingPluginId = plugin.id;
    if (titleEl) titleEl.textContent = `Editing: ${plugin.name}`;
    if (badgeEl) { badgeEl.textContent = plugin.enabled === false ? 'Disabled' : 'Enabled'; badgeEl.className = `badge ${plugin.enabled === false ? 'drm' : 'mp4'}`; }
    codeEl.value = plugin.code || PLUGIN_STARTER_TEMPLATE;
  }
  updatePluginMetaPreview();
}

function renderPluginsPane() {
  const tbody = document.getElementById('plugin-rows');
  const cnt = document.getElementById('plugin-count');
  if (cnt) cnt.textContent = String(userPlugins.length + (enableBuiltinJsonLd ? BUILTIN_PLUGINS.length : 0));
  if (!tbody) return;
  tbody.innerHTML = '';

  const all = [
    ...userPlugins.map((p) => ({ ...p, builtin: false })),
    ...BUILTIN_PLUGINS.map((b) => ({ ...b, enabled: enableBuiltinJsonLd, builtin: true })),
  ];

  for (const p of all) {
    const tr = document.createElement('tr');
    if (!p.builtin && p.id === editingPluginId) tr.className = 'selected';

    const tdOn = document.createElement('td');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = p.enabled !== false;
    cb.title = p.enabled !== false ? 'Disable plugin' : 'Enable plugin';
    cb.onclick = async (ev) => {
      ev.stopPropagation();
      if (api) {
        const res = await api.runtime.sendMessage({ type: 'togglePlugin', id: p.id, enabled: cb.checked });
        if (res?.ok) {
          if (p.builtin) enableBuiltinJsonLd = res.enableBuiltinJsonLd;
          else userPlugins = sanitizeUserPlugins(res.plugins);
        }
      } else if (p.builtin) {
        enableBuiltinJsonLd = cb.checked;
      } else {
        userPlugins = userPlugins.map((x) => (x.id === p.id ? { ...x, enabled: cb.checked } : x));
      }
      renderPluginsPane();
    };
    tdOn.appendChild(cb);

    const tdName = document.createElement('td');
    const strong = document.createElement('div');
    strong.style.fontWeight = '600';
    strong.textContent = `${p.name} v${p.version || '1.0.0'}`;
    const desc = document.createElement('div');
    desc.className = 'muted';
    desc.textContent = p.description || p.id;
    tdName.append(strong, desc);

    const tdMatch = document.createElement('td');
    const mCell = document.createElement('div');
    mCell.className = 'domain-chip-cell';
    for (const pat of (p.matches || []).slice(0, 4)) {
      const tag = document.createElement('span');
      tag.className = 'domain-chip-tag';
      tag.textContent = pat;
      mCell.appendChild(tag);
    }
    tdMatch.appendChild(mCell);

    const tdType = document.createElement('td');
    const tb = document.createElement('span');
    tb.className = `badge ${p.builtin ? 'muted' : 'mp4'}`;
    tb.textContent = p.builtin ? 'BUILT-IN' : 'USER JS';
    tdType.appendChild(tb);

    const tdAct = document.createElement('td');
    tdAct.style.whiteSpace = 'nowrap';
    if (!p.builtin) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn sm secondary';
      editBtn.textContent = 'Edit';
      editBtn.onclick = (ev) => {
        ev.stopPropagation();
        loadPluginIntoEditor(p);
        renderPluginsPane();
      };
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn sm danger';
      delBtn.style.marginLeft = '4px';
      delBtn.textContent = 'Delete';
      delBtn.onclick = async (ev) => {
        ev.stopPropagation();
        if (api) {
          const res = await api.runtime.sendMessage({ type: 'deletePlugin', id: p.id });
          if (res?.ok) userPlugins = sanitizeUserPlugins(res.plugins);
        } else {
          userPlugins = userPlugins.filter((x) => x.id !== p.id);
        }
        if (editingPluginId === p.id) loadPluginIntoEditor(userPlugins[0] || null);
        renderPluginsPane();
        setStatus(`Deleted plugin "${p.name}".`);
      };
      tdAct.append(editBtn, delBtn);
      tr.onclick = () => { loadPluginIntoEditor(p); renderPluginsPane(); };
    } else {
      const info = document.createElement('span');
      info.className = 'muted';
      info.textContent = p.id === BUILTIN_JSONLD_PLUGIN_META.id ? 'JSON-LD' : 'Domain scraper';
      tdAct.appendChild(info);
    }

    tr.append(tdOn, tdName, tdMatch, tdType, tdAct);
    tbody.appendChild(tr);
  }
}

document.getElementById('pl-code')?.addEventListener('input', updatePluginMetaPreview);

document.getElementById('pl-new-btn')?.addEventListener('click', () => {
  loadPluginIntoEditor(null);
  renderPluginsPane();
  document.getElementById('pl-code')?.focus();
});

document.getElementById('pl-template-btn')?.addEventListener('click', () => {
  const el = document.getElementById('pl-code');
  if (el) {
    el.value = PLUGIN_STARTER_TEMPLATE;
    updatePluginMetaPreview();
  }
});

document.getElementById('pl-import-btn')?.addEventListener('click', () => {
  document.getElementById('pl-file-input')?.click();
});

document.getElementById('pl-file-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  editingPluginId = null;
  const codeEl = document.getElementById('pl-code');
  if (codeEl) codeEl.value = text;
  updatePluginMetaPreview();
  setStatus(`Loaded ${file.name} into plugin editor — review and click Save plugin.`);
  e.target.value = '';
});

document.getElementById('pl-export-btn')?.addEventListener('click', () => {
  const code = document.getElementById('pl-code')?.value || '';
  const meta = extractPluginMetadata(code);
  const slug = meta.id || 'streamcatch-plugin';
  const blob = new Blob([`${code.trimEnd()}\n`], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.streamcatch.js`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`Exported ${slug}.streamcatch.js.`);
});

document.getElementById('pl-validate-btn')?.addEventListener('click', async () => {
  const code = document.getElementById('pl-code')?.value || '';
  const out = document.getElementById('pl-test-output');
  const meta = extractPluginMetadata(code);
  if (!meta.ok) {
    if (out) out.textContent = `Validation failed: ${meta.error}`;
    return;
  }
  const sb = await validatePluginInSandbox(code);
  if (!sb.ok) {
    if (out) out.textContent = `Sandbox syntax/runtime error: ${sb.error}`;
    return;
  }
  if (out) {
    out.textContent = `Valid plugin "${meta.name}" (id: ${meta.id}, v${meta.version}) · ${meta.matches.length} match pattern(s) · discover(): OK · resolve(): ${meta.hasResolve ? 'OK' : 'optional (uses hoster URL)'}`;
  }
});

document.getElementById('pl-run-test-btn')?.addEventListener('click', async () => {
  const code = document.getElementById('pl-code')?.value || '';
  const testUrl = document.getElementById('pl-test-url')?.value.trim() || 'https://video.example.org/shows/northern-lights';
  const sampleHtml = document.getElementById('pl-test-html')?.value.trim() || SAMPLE_TEST_HTML;
  const out = document.getElementById('pl-test-output');
  if (out) out.textContent = 'Running discover(ctx) inside isolated sandbox…';
  const fetchRpc = api ? (url, options) => api.runtime.sendMessage({ type: 'pluginFetch', url, options }) : null;
  const res = await runPluginDiscover({ id: 'test', name: 'Test', code }, { url: testUrl, html: sampleHtml, title: 'Sample Page' }, fetchRpc);
  if (!res.ok) {
    if (out) out.textContent = `Error: ${res.error}`;
    return;
  }
  const cat = res.catalog;
  const epLines = cat.seasons.flatMap((s) => s.episodes.map((e) => `  • ${e.code || e.id} ${e.title} [${e.hosters.map((h) => h.name).join(', ')}]`));
  if (out) {
    out.textContent = `OK (${cat.kind}) "${cat.title}" — ${cat.seasons.length} season(s), ${cat.totalEpisodes} item(s):\n${epLines.slice(0, 6).join('\n')}${res.logs?.length ? `\nLogs: ${res.logs.join(' | ')}` : ''}`;
  }
});

document.getElementById('pl-save-btn')?.addEventListener('click', async () => {
  const code = document.getElementById('pl-code')?.value || '';
  const meta = extractPluginMetadata(code);
  if (!meta.ok) {
    setStatus(`Cannot save plugin: ${meta.error}`);
    return;
  }
  const payload = {
    id: meta.id,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    matches: meta.matches,
    enabled: true,
    code,
  };
  if (api) {
    const res = await api.runtime.sendMessage({ type: 'savePlugin', plugin: payload, previousId: editingPluginId });
    if (!res?.ok) {
      setStatus(`Save failed: ${res?.error || 'unknown error'}`);
      return;
    }
    userPlugins = sanitizeUserPlugins(res.plugins);
    editingPluginId = res.plugin.id;
  } else {
    const prev = editingPluginId || payload.id;
    userPlugins = [payload, ...userPlugins.filter((p) => p.id !== prev && p.id !== payload.id)];
    editingPluginId = payload.id;
  }
  renderPluginsPane();
  loadPluginIntoEditor(userPlugins.find((p) => p.id === editingPluginId) || null);
  setStatus(`Saved plugin "${meta.name}" (${meta.matches.join(', ')}).`);
});

if (api) {
  Promise.all([
    api.runtime.sendMessage({ type: 'getFilterConfig' }),
    api.runtime.sendMessage({ type: 'getTabState' }),
    api.runtime.sendMessage({ type: 'getJobs' }).catch(() => null),
    api.runtime.sendMessage({ type: 'getPlugins' }).catch(() => null),
  ]).then(([fRes, tRes, jRes, pRes]) => {
    if (fRes?.ok && fRes.filterConfig) config = fRes.filterConfig;
    if (pRes?.ok) {
      userPlugins = sanitizeUserPlugins(pRes.plugins);
      enableBuiltinJsonLd = pRes.enableBuiltinJsonLd !== false;
    }
    if (tRes?.settings) {
      prefs = {
        defaultContainer: tRes.settings.defaultContainer || 'mkv',
        filenameTemplate: tRes.settings.filenameTemplate || '{title}',
        cleanTitle: tRes.settings.cleanTitle !== false,
        stripMetadata: tRes.settings.stripMetadata !== false,
        embedSourceUrl: tRes.settings.embedSourceUrl !== false,
        defaultVideoTitle: tRes.settings.defaultVideoTitle || '',
        defaultVideoLanguage: tRes.settings.defaultVideoLanguage || '',
        defaultAudioLanguages: Array.isArray(tRes.settings.defaultAudioLanguages) ? tRes.settings.defaultAudioLanguages : [],
        defaultMetadataComment: tRes.settings.defaultMetadataComment || '',
        defaultThumbnailMode: tRes.settings.defaultThumbnailMode || 'none',
        defaultThumbnailSaveSidecar: Boolean(tRes.settings.defaultThumbnailSaveSidecar),
        defaultPresetId: tRes.settings.defaultPresetId || '',
        enableMetadataLookup: tRes.settings.enableMetadataLookup !== false,
        userPresets: Array.isArray(tRes.settings.userPresets) ? tRes.settings.userPresets : [],
        connections: tRes.settings.connections ?? 'auto',
        maxConnectionsPerHost: tRes.settings.maxConnectionsPerHost ?? 'auto',
        maxConcurrentJobs: tRes.settings.maxConcurrentJobs ?? 3,
        userAgentMode: tRes.settings.userAgentMode || 'browser',
        customUserAgent: tRes.settings.customUserAgent || '',
        preferredResolutions: tRes.settings.preferences?.preferredResolutions || ['2160p', '1080p', '720p', '480p'],
        preferredAudioLanguages: tRes.settings.preferences?.preferredAudioLanguages || ['deu', 'eng'],
        preferredSubtitleLanguages: tRes.settings.preferences?.preferredSubtitleLanguages || ['deu', 'eng'],
      };
      activePresetId = prefs.defaultPresetId || 'bilingual-de-en';
    }
    if (jRes?.ok && Array.isArray(jRes.jobs) && jRes.jobs.length > 0) {
      const fromJobs = jRes.jobs.slice(0, 8).map((j) => {
        const ep = parseEpisodeInfo(j.filename || '', j.sourceUrl || '');
        const isShow = ep.season !== null && ep.episode !== null;
        return {
          id: `job-${j.id}`,
          label: `Recent: ${j.filename}.${j.container || 'mkv'}`,
          kind: isShow ? 'show' : 'movie',
          name: ep.show || j.filename,
          showname: ep.show || j.filename,
          title: j.filename,
          season: ep.season,
          episode: ep.episode,
          episodename: '',
          year: '',
          titles: { eng: ep.show || j.filename, ger: ep.show || j.filename },
          episodeTitles: {},
          mediaInfo: j.mediaInfo || null,
          container: j.container || 'mkv',
          domain: j.host || '',
        };
      });
      exampleSamples = [...fromJobs, ...DEMO_TEMPLATE_SAMPLES];
    }
    renderAll();
    renderPluginsPane();
    loadPluginIntoEditor(userPlugins[0] || null);
    applyQueryPrefill();
  });
} else {
  renderAll();
  renderPluginsPane();
  loadPluginIntoEditor(userPlugins[0] || null);
  const testHtmlEl = document.getElementById('pl-test-html');
  if (testHtmlEl) testHtmlEl.value = SAMPLE_TEST_HTML;
  applyQueryPrefill();
}
