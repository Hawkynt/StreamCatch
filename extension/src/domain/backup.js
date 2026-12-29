// Portable settings, filter rules, custom template presets & companion limits backup/import (spec §9).

import { DEFAULT_GLOBAL_FILTER } from './filters.js';
import { sanitizeUserPlugins, sanitizeCatalogPreferencesMap } from './plugins.js';

export const BACKUP_SCHEMA = 'streamcatch.settings.v1';
export const BACKUP_VERSION = 1;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PORTABLE_SETTINGS_KEYS = new Set([
  'port',
  'defaultContainer',
  'filenameTemplate',
  'cleanTitle',
  'connections',
  'maxConnectionsPerHost',
  'maxConcurrentJobs',
  'userAgentMode',
  'customUserAgent',
  'useExtractor',
  'stripMetadata',
  'defaultVideoTitle',
  'defaultVideoLanguage',
  'defaultAudioLanguages',
  'defaultSubtitleLanguages',
  'embedSourceUrl',
  'defaultMetadataComment',
  'defaultThumbnailMode',
  'defaultThumbnailSaveSidecar',
  'defaultPresetId',
  'enableMetadataLookup',
  'enableBuiltinJsonLd',
  'userPresets',
  'userPlugins',
  'catalogPreferences',
  'preferences',
  'preferredResolutions',
  'preferredAudioLanguages',
  'preferredSubtitleLanguages',
]);

const PORTABLE_COMPANION_KEYS = new Set([
  'maxConcurrentJobs',
  'maxConnectionsPerJob',
  'maxConnectionsPerHost',
  'hostLimits',
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function safeClone(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(safeClone);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k) || v === undefined || typeof v === 'function') continue;
    out[k] = safeClone(v);
  }
  return out;
}

function sanitizePresets(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !item.id.trim()) continue;
    const id = item.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      ...safeClone(item),
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      builtin: false,
    });
  }
  return out;
}

function sanitizeSettings(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!PORTABLE_SETTINGS_KEYS.has(k) || v === undefined || typeof v === 'function') continue;
    if (k === 'userPresets') {
      out.userPresets = sanitizePresets(v);
    } else if (k === 'userPlugins') {
      out.userPlugins = sanitizeUserPlugins(v);
    } else if (k === 'catalogPreferences') {
      out.catalogPreferences = sanitizeCatalogPreferencesMap(v);
    } else {
      out[k] = safeClone(v);
    }
  }
  return out;
}

function sanitizeDomains(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [pattern, rule] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(pattern) || !pattern.trim() || !isPlainObject(rule)) continue;
    out[pattern.trim()] = safeClone(rule);
  }
  return out;
}

function sanitizeHostLimits(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [host, val] of Object.entries(raw)) {
    if (FORBIDDEN_KEYS.has(host) || !host.trim()) continue;
    const h = host.trim().toLowerCase();
    if (val === 'auto') {
      out[h] = 'auto';
    } else {
      const n = Number(val);
      if (Number.isInteger(n) && n >= 1 && n <= 128) out[h] = n;
    }
  }
  return out;
}

function sanitizeCompanion(raw) {
  if (!isPlainObject(raw)) return { hostLimits: {} };
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!PORTABLE_COMPANION_KEYS.has(k) || v === undefined) continue;
    if (k === 'hostLimits') {
      out.hostLimits = sanitizeHostLimits(v);
    } else {
      out[k] = safeClone(v);
    }
  }
  if (!out.hostLimits) out.hostLimits = {};
  return out;
}

export function exportBackupPayload({
  settings = {},
  filterConfig = {},
  companionSettings = null,
  now = new Date(),
} = {}) {
  const ts = now instanceof Date ? now : new Date(now);
  const exportedAt = Number.isNaN(ts.getTime()) ? new Date().toISOString() : ts.toISOString();

  const cleanSettings = sanitizeSettings(settings);
  const cleanGlobal = isPlainObject(filterConfig?.global)
    ? safeClone(filterConfig.global)
    : safeClone(DEFAULT_GLOBAL_FILTER);
  const cleanDomains = sanitizeDomains(filterConfig?.domains);

  const companionSource = isPlainObject(companionSettings)
    ? companionSettings
    : {
        maxConcurrentJobs: cleanSettings.maxConcurrentJobs,
        maxConnectionsPerJob: cleanSettings.connections,
        maxConnectionsPerHost: cleanSettings.maxConnectionsPerHost,
        hostLimits: {},
      };

  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt,
    settings: cleanSettings,
    filterConfig: {
      global: cleanGlobal,
      domains: cleanDomains,
    },
    companion: sanitizeCompanion(companionSource),
  };
}

export function parseBackupPayload(rawInput) {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return { ok: false, error: 'Backup JSON is empty.' };
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, error: `Invalid JSON: ${err.message}` };
    }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Backup payload must be a JSON object.' };
  }

  if (parsed.schema !== undefined && parsed.schema !== BACKUP_SCHEMA) {
    return { ok: false, error: `Unsupported backup schema "${parsed.schema}" (expected "${BACKUP_SCHEMA}").` };
  }

  if (parsed.version !== undefined) {
    const v = Number(parsed.version);
    if (!Number.isInteger(v) || v < 1 || v > BACKUP_VERSION) {
      return { ok: false, error: `Unsupported backup version "${parsed.version}".` };
    }
  }

  const hasRawSettings = isPlainObject(parsed.settings);
  const hasRawFilter = isPlainObject(parsed.filterConfig);
  const hasRawCompanion = isPlainObject(parsed.companion);

  if (!hasRawSettings && !hasRawFilter && !hasRawCompanion) {
    return { ok: false, error: 'Backup file contains no settings, filter rules, or companion limits.' };
  }

  const cleanSettings = hasRawSettings ? sanitizeSettings(parsed.settings) : {};
  const cleanGlobal = isPlainObject(parsed.filterConfig?.global) ? safeClone(parsed.filterConfig.global) : null;
  const cleanDomains = isPlainObject(parsed.filterConfig?.domains) ? sanitizeDomains(parsed.filterConfig.domains) : {};
  const cleanCompanion = hasRawCompanion ? sanitizeCompanion(parsed.companion) : null;

  const backup = {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
    settings: cleanSettings,
    filterConfig: {
      global: cleanGlobal,
      domains: cleanDomains,
    },
    companion: cleanCompanion,
  };

  const summary = {
    domainCount: Object.keys(cleanDomains).length,
    userPresetCount: Array.isArray(cleanSettings.userPresets) ? cleanSettings.userPresets.length : 0,
    userPluginCount: Array.isArray(cleanSettings.userPlugins) ? cleanSettings.userPlugins.length : 0,
    hostLimitCount: Object.keys(cleanCompanion?.hostLimits || {}).length,
    hasGlobalFilter: Boolean(cleanGlobal && Object.keys(cleanGlobal).length > 0),
    hasSettings: Object.keys(cleanSettings).length > 0,
    hasCompanion: Boolean(
      cleanCompanion && (
        Object.keys(cleanCompanion.hostLimits || {}).length > 0
        || cleanCompanion.maxConcurrentJobs !== undefined
        || cleanCompanion.maxConnectionsPerJob !== undefined
        || cleanCompanion.maxConnectionsPerHost !== undefined
      ),
    ),
    exportedAt: backup.exportedAt,
  };

  return { ok: true, backup, summary };
}

export function applyBackup({
  currentSettings = {},
  currentFilterConfig = {},
  backup,
  mode = 'merge',
} = {}) {
  const isReplace = mode === 'replace';
  const curSettings = safeClone(isPlainObject(currentSettings) ? currentSettings : {});
  const curGlobal = isPlainObject(currentFilterConfig?.global) ? safeClone(currentFilterConfig.global) : {};
  const curDomains = sanitizeDomains(currentFilterConfig?.domains);

  const inSettings = isPlainObject(backup?.settings) ? sanitizeSettings(backup.settings) : {};
  const inGlobal = isPlainObject(backup?.filterConfig?.global) ? safeClone(backup.filterConfig.global) : null;
  const inDomains = sanitizeDomains(backup?.filterConfig?.domains);
  const inCompanion = isPlainObject(backup?.companion) ? sanitizeCompanion(backup.companion) : null;

  // Settings merge/replace
  const nextSettings = isReplace
    ? (curSettings.port !== undefined ? { port: curSettings.port } : {})
    : { ...curSettings };
  for (const [k, v] of Object.entries(inSettings)) {
    if (k === 'userPresets' || k === 'userPlugins' || k === 'catalogPreferences') continue;
    if (k === 'preferences' && isPlainObject(v) && !isReplace && isPlainObject(curSettings.preferences)) {
      nextSettings.preferences = { ...curSettings.preferences, ...safeClone(v) };
    } else {
      nextSettings[k] = safeClone(v);
    }
  }

  const incomingPresets = sanitizePresets(inSettings.userPresets);
  if (isReplace) {
    nextSettings.userPresets = incomingPresets;
  } else {
    const mergedPresets = sanitizePresets(curSettings.userPresets);
    for (const preset of incomingPresets) {
      const idx = mergedPresets.findIndex((p) => p.id === preset.id);
      if (idx >= 0) mergedPresets[idx] = preset;
      else mergedPresets.push(preset);
    }
    nextSettings.userPresets = mergedPresets;
  }

  const incomingPlugins = sanitizeUserPlugins(inSettings.userPlugins);
  if (isReplace) {
    nextSettings.userPlugins = incomingPlugins;
  } else {
    const mergedPlugins = sanitizeUserPlugins(curSettings.userPlugins);
    for (const plug of incomingPlugins) {
      const idx = mergedPlugins.findIndex((p) => p.id === plug.id);
      if (idx >= 0) mergedPlugins[idx] = plug;
      else mergedPlugins.push(plug);
    }
    nextSettings.userPlugins = mergedPlugins;
  }

  const incomingCatPrefs = sanitizeCatalogPreferencesMap(inSettings.catalogPreferences);
  if (isReplace) {
    nextSettings.catalogPreferences = incomingCatPrefs;
  } else {
    nextSettings.catalogPreferences = {
      ...sanitizeCatalogPreferencesMap(curSettings.catalogPreferences),
      ...incomingCatPrefs,
    };
  }

  // FilterConfig merge/replace
  const nextGlobal = isReplace
    ? { ...safeClone(DEFAULT_GLOBAL_FILTER), ...(inGlobal || {}) }
    : { ...safeClone(DEFAULT_GLOBAL_FILTER), ...curGlobal, ...(inGlobal || {}) };

  const nextDomains = isReplace
    ? inDomains
    : { ...curDomains, ...inDomains };

  // Companion settings payload (applied best-effort to live companion)
  const companion = inCompanion
    ? {
        ...(inCompanion.maxConcurrentJobs !== undefined ? { maxConcurrentJobs: inCompanion.maxConcurrentJobs } : {}),
        ...(inCompanion.maxConnectionsPerJob !== undefined ? { maxConnectionsPerJob: inCompanion.maxConnectionsPerJob } : {}),
        ...(inCompanion.maxConnectionsPerHost !== undefined ? { maxConnectionsPerHost: inCompanion.maxConnectionsPerHost } : {}),
        ...(Object.keys(inCompanion.hostLimits || {}).length > 0 || isReplace ? { hostLimits: safeClone(inCompanion.hostLimits || {}) } : {}),
      }
    : null;

  return {
    settings: nextSettings,
    filterConfig: {
      global: nextGlobal,
      domains: nextDomains,
    },
    companion,
  };
}
