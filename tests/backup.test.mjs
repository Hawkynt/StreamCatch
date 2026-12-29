import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_SCHEMA,
  exportBackupPayload,
  parseBackupPayload,
  applyBackup,
} from '../extension/src/domain/backup.js';
import { DEFAULT_GLOBAL_FILTER } from '../extension/src/domain/filters.js';

test('exportBackupPayload produces portable v1 JSON without ephemeral runtime keys', () => {
  const payload = exportBackupPayload({
    settings: {
      port: 8770,
      defaultContainer: 'mkv',
      userAgentMode: 'browser',
      userPresets: [{ id: 'user-anime', name: 'Anime DE/JP', movie: {}, show: {} }],
    },
    filterConfig: {
      global: { ...DEFAULT_GLOBAL_FILTER, minDurationSeconds: 20 },
      domains: {
        '*.example.org': { enabled: true, allowedTypes: ['hls'], minAudioTracks: 1, maxAudioTracks: 1 },
      },
    },
    companionSettings: {
      maxConcurrentJobs: 4,
      maxConnectionsPerJob: 'auto',
      maxConnectionsPerHost: 6,
      hostLimits: { 'cdn.example.org': 3 },
    },
    now: new Date('2026-12-29T08:20:00Z'),
  });

  assert.equal(payload.schema, BACKUP_SCHEMA);
  assert.equal(payload.version, 1);
  assert.equal(payload.exportedAt, '2026-12-29T08:20:00.000Z');
  assert.equal(payload.filterConfig.domains['*.example.org'].minAudioTracks, 1);
  assert.equal(payload.companion.hostLimits['cdn.example.org'], 3);
  assert.equal(payload.settings.userPresets.length, 1);
});

test('parseBackupPayload validates structure, reports summary counts and rejects corrupt input', () => {
  assert.equal(parseBackupPayload('not valid json').ok, false);
  assert.equal(parseBackupPayload('{}').ok, false);
  assert.equal(parseBackupPayload('{"schema":"unknown.v99"}').ok, false);

  const raw = JSON.stringify({
    schema: BACKUP_SCHEMA,
    version: 1,
    exportedAt: '2026-12-29T08:20:00.000Z',
    settings: {
      defaultContainer: 'mp4',
      userPresets: [
        { id: 'user-1', name: 'Preset One', movie: {}, show: {} },
        { id: 'user-2', name: 'Preset Two', movie: {}, show: {} },
      ],
    },
    filterConfig: {
      global: { minDurationSeconds: 30 },
      domains: {
        'a.example': { enabled: true },
        'b.example': { enabled: false },
      },
    },
    companion: { hostLimits: { 'cdn.example': 4 } },
  });

  const parsed = parseBackupPayload(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.domainCount, 2);
  assert.equal(parsed.summary.userPresetCount, 2);
  assert.equal(parsed.summary.hostLimitCount, 1);
  assert.equal(parsed.summary.hasGlobalFilter, true);
});

test('applyBackup supports non-destructive merge and full replace without mutating inputs', () => {
  const currentSettings = {
    port: 8770,
    defaultContainer: 'mkv',
    userPresets: [{ id: 'user-keep', name: 'Existing Preset', movie: {}, show: {} }],
  };
  const currentFilterConfig = {
    global: { ...DEFAULT_GLOBAL_FILTER, minDurationSeconds: 10 },
    domains: {
      'keep.example': { enabled: true, minHeight: 720 },
      'overlap.example': { enabled: true, minHeight: 480 },
    },
  };
  const incoming = parseBackupPayload({
    schema: BACKUP_SCHEMA,
    version: 1,
    settings: {
      defaultContainer: 'avi',
      userPresets: [{ id: 'user-imported', name: 'Imported Preset', movie: {}, show: {} }],
    },
    filterConfig: {
      global: { minDurationSeconds: 25 },
      domains: {
        'overlap.example': { enabled: true, minHeight: 1080 },
        'added.example': { enabled: false },
      },
    },
    companion: { maxConcurrentJobs: 5, hostLimits: { 'cdn.example': 2 } },
  }).backup;

  // Merge keeps keep.example + user-keep while updating overlap.example + adding added.example + user-imported
  const merged = applyBackup({
    currentSettings,
    currentFilterConfig,
    backup: incoming,
    mode: 'merge',
  });
  assert.equal(merged.settings.defaultContainer, 'avi');
  assert.equal(merged.settings.port, 8770);
  assert.deepEqual(
    merged.settings.userPresets.map((p) => p.id).sort(),
    ['user-imported', 'user-keep'],
  );
  assert.equal(merged.filterConfig.domains['keep.example'].minHeight, 720);
  assert.equal(merged.filterConfig.domains['overlap.example'].minHeight, 1080);
  assert.equal(merged.filterConfig.domains['added.example'].enabled, false);
  assert.equal(merged.filterConfig.global.minDurationSeconds, 25);

  // Replace drops keep.example and user-keep
  const replaced = applyBackup({
    currentSettings,
    currentFilterConfig,
    backup: incoming,
    mode: 'replace',
  });
  assert.equal(replaced.filterConfig.domains['keep.example'], undefined);
  assert.equal(replaced.filterConfig.domains['added.example'].enabled, false);
  assert.deepEqual(replaced.settings.userPresets.map((p) => p.id), ['user-imported']);

  // Original inputs untouched
  assert.equal(currentFilterConfig.domains['overlap.example'].minHeight, 480);
  assert.equal(currentSettings.userPresets.length, 1);
});

test('backup round-trip strips dangerous keys and replace clears omitted custom settings', () => {
  const maliciousJson = '{"schema":"streamcatch.settings.v1","version":1,"settings":{"defaultContainer":"mp4","ephemeralFlag":true,"__proto__":{"polluted":true}},"filterConfig":{"domains":{"__proto__":{"enabled":false},"safe.example":{"enabled":true}}},"companion":{"hostLimits":{"cdn.example":4,"bad.example":999,"__proto__":2}}}';
  const parsed = parseBackupPayload(maliciousJson);
  assert.equal(parsed.ok, true);
  assert.equal(({}).polluted, undefined);
  assert.equal(parsed.backup.settings.ephemeralFlag, undefined);
  assert.equal(parsed.backup.companion.hostLimits['cdn.example'], 4);
  assert.equal(parsed.backup.companion.hostLimits['bad.example'], undefined);
  assert.deepEqual(Object.keys(parsed.backup.filterConfig.domains), ['safe.example']);

  const replaced = applyBackup({
    currentSettings: { port: 8770, customUserAgent: 'OldCustomUA/1.0', defaultContainer: 'mkv' },
    currentFilterConfig: { global: DEFAULT_GLOBAL_FILTER, domains: { 'old.example': { enabled: true } } },
    backup: parsed.backup,
    mode: 'replace',
  });
  assert.equal(replaced.settings.port, 8770);
  assert.equal(replaced.settings.defaultContainer, 'mp4');
  assert.equal(replaced.settings.customUserAgent, undefined);
  assert.deepEqual(Object.keys(replaced.filterConfig.domains), ['safe.example']);
});

test('backup export/parse/merge/replace preserves and merges userPlugins cleanly', () => {
  const existingPlug = { id: 'local-p', name: 'Local', matches: ['*://a.example/*'], code: 'export default { name: "Local", matches: ["*://a.example/*"], discover() {} }' };
  const importedPlug = { id: 'imp-p', name: 'Imported', matches: ['*://b.example/*'], code: 'export default { name: "Imported", matches: ["*://b.example/*"], discover() {} }' };
  const payload = exportBackupPayload({
    settings: {
      userPlugins: [importedPlug],
      catalogPreferences: {
        'imp-p': {
          priorityOrder: ['language', 'hoster', 'resolution'],
          preferredLanguages: ['deu', 'eng'],
          preferredResolutions: ['1080p', '720p'],
          preferredHosters: ['Hoster A'],
          comboRules: [{ language: 'deu', resolution: '1080p', hoster: 'Hoster A' }],
        },
      },
    },
    filterConfig: { global: DEFAULT_GLOBAL_FILTER, domains: {} },
  });
  const parsed = parseBackupPayload(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.userPluginCount, 1);
  assert.deepEqual(parsed.backup.settings.catalogPreferences['imp-p'].priorityOrder, ['language', 'hoster', 'resolution']);

  const merged = applyBackup({
    currentSettings: {
      userPlugins: [existingPlug],
      catalogPreferences: { 'local-p': { priorityOrder: ['language', 'resolution', 'hoster'] } },
    },
    currentFilterConfig: { global: DEFAULT_GLOBAL_FILTER, domains: {} },
    backup: parsed.backup,
    mode: 'merge',
  });
  assert.deepEqual(merged.settings.userPlugins.map((p) => p.id).sort(), ['imp-p', 'local-p']);
  assert.ok(merged.settings.catalogPreferences['local-p']);
  assert.ok(merged.settings.catalogPreferences['imp-p']);

  const replaced = applyBackup({
    currentSettings: { userPlugins: [existingPlug] },
    currentFilterConfig: { global: DEFAULT_GLOBAL_FILTER, domains: {} },
    backup: parsed.backup,
    mode: 'replace',
  });
  assert.deepEqual(replaced.settings.userPlugins.map((p) => p.id), ['imp-p']);
});
