// Background worker smoke test: import main.js with stubbed browser globals and
// dispatch every message type. Guards against undefined helpers (e.g. the old
// resolveTab ReferenceError in getTabDocument) and checks the built-in providers
// surface through getTabState/getTabDocument.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const listeners = [];
const noop = () => {};
const eventStub = () => ({ addListener: noop, removeListener: noop, hasListener: () => false });

const store = { settings: {} };
const DOC_URL = 'https://www.anime-loads.org/media/one-piece';
const DOC = {
  url: DOC_URL,
  title: 'One Piece (1999, Anime Series)',
  html: '<html><head><title>One Piece (1999, Anime Series)</title></head><body><h1>One Piece</h1></body></html>',
};

globalThis.browser = {
  runtime: {
    id: 'smoke',
    getManifest: () => ({ version: '0.0.0' }),
    onMessage: { addListener: (fn) => listeners.push(fn) },
    onInstalled: eventStub(),
    onStartup: eventStub(),
    sendMessage: async () => ({}),
    getURL: (p) => String(p),
  },
  storage: {
    local: {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: store[keys] };
        if (Array.isArray(keys)) return Object.fromEntries(keys.map((k) => [k, store[k]]));
        return { ...store };
      },
      async set(obj) { Object.assign(store, obj); },
      async remove() {},
    },
  },
  tabs: {
    async get(id) {
      return { id: Number.isInteger(id) ? id : 1, url: DOC_URL, title: DOC.title, favIconUrl: '' };
    },
    async query() { return [{ id: 1, url: DOC_URL, title: DOC.title, favIconUrl: '' }]; },
    async create() { return { id: 2 }; },
    async sendMessage() { return {}; },
    onRemoved: eventStub(), onUpdated: eventStub(), onActivated: eventStub(), onReplaced: eventStub(),
  },
  scripting: {
    async executeScript() { return [{ result: { ...DOC } }]; },
    async getRegisteredContentScripts() { return []; },
    async registerContentScripts() {},
  },
  webRequest: {
    onBeforeRequest: eventStub(), onCompleted: eventStub(), onErrorOccurred: eventStub(),
    onSendHeaders: eventStub(), onHeadersReceived: eventStub(),
  },
  alarms: { create: noop, clear: noop, onAlarm: eventStub() },
  i18n: { getMessage: (k) => k },
  menus: { removeAll: noop, create: noop, onClicked: eventStub() },
  commands: { onCommand: eventStub() },
  notifications: { create: noop },
  cookies: { get: async () => null, getAll: async () => [] },
};
globalThis.chrome = globalThis.browser;

await import('../extension/src/background/main.js');

const listener = listeners[0];
assert.equal(typeof listener, 'function', 'background registered a message listener');

function dispatch(type, payload = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (res) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };
    const timer = setTimeout(() => done({ ok: false, error: '__timeout__' }), 15_000);
    try {
      listener({ type, ...payload }, { tab: { id: 1, url: DOC_URL } }, (res) => {
        clearTimeout(timer);
        done(res);
      });
    } catch (err) {
      clearTimeout(timer);
      done({ ok: false, error: `${err?.constructor?.name || 'Error'}: ${err?.message || err}` });
    }
  });
}

const TYPES = [
  'sniffedManifest', 'getTabState', 'probeStream', 'lookupMetadata', 'directDownload',
  'startDownload', 'setJobConnections', 'updateJobMetadata', 'updateCompanionSettings',
  'getAllTabsStreams', 'toggleDomainAutoDownload', 'getJobs', 'pauseJob', 'resumeJob',
  'stopJob', 'cancelJob', 'deleteJob', 'getFilterConfig', 'saveFilterConfig', 'saveSettings',
  'exportBackup', 'importBackup', 'getPlugins', 'saveCatalogPreferences', 'savePlugin',
  'deletePlugin', 'togglePlugin', 'getTabDocument', 'pluginFetch', 'queueCatalogItem',
  'openManager',
];

const PAYLOADS = {
  sniffedManifest: { url: DOC_URL, manifestUrl: DOC_URL, text: '#EXTM3U' },
  probeStream: { streamUrl: 'https://cdn.example/master.m3u8' },
  lookupMetadata: { title: 'x', url: DOC_URL },
  directDownload: { url: 'https://cdn.example/x.mp4', filename: 'x' },
  startDownload: { job: { url: 'https://cdn.example/x.mp4', filename: 'x' } },
  setJobConnections: { jobId: 1, connections: 4 },
  updateJobMetadata: { jobId: 1, metadata: {} },
  updateCompanionSettings: { port: 8770 },
  getAllTabsStreams: {},
  toggleDomainAutoDownload: { host: 'anime-loads.org', enabled: true },
  getJobs: {},
  pauseJob: { jobId: 1 },
  resumeJob: { jobId: 1 },
  stopJob: { jobId: 1 },
  cancelJob: { jobId: 1 },
  deleteJob: { jobId: 1 },
  getFilterConfig: {},
  saveFilterConfig: { config: {} },
  saveSettings: { settings: {} },
  exportBackup: {},
  importBackup: { payload: { version: 1 } },
  getPlugins: {},
  saveCatalogPreferences: { pluginId: 'builtin-animeloads', preferences: {} },
  savePlugin: { plugin: { id: 'p1', name: 'P1', code: 'export default {}', matches: ['*://*.example.org/*'] } },
  deletePlugin: { id: 'p1' },
  togglePlugin: { id: 'builtin-animeloads', enabled: true },
  getTabDocument: { tabId: 1 },
  pluginFetch: { url: 'https://www.anime-loads.org/files/captcha', options: { method: 'POST', body: 'cID=x&rT=1' } },
  queueCatalogItem: {
    item: {
      streamUrl: 'https://cdn.example/master.m3u8', streamType: 'hls',
      filename: 'One Piece 0001', pageUrl: DOC_URL, pageHost: 'www.anime-loads.org',
    },
  },
  openManager: { tabId: 1, view: 'catalog' },
};

test('every background message type answers without undefined references', async () => {
  const broken = [];
  for (const type of TYPES) {
    const res = await dispatch(type, PAYLOADS[type] || {});
    const err = String(res?.error || '');
    if (/is not defined|__timeout__/.test(err)) broken.push(`${type}: ${err}`);
  }
  assert.deepEqual(broken, [], `handlers with undefined helpers or timeouts:\n${broken.join('\n')}`);
});

test('getTabDocument reads the tab HTML (resolveTargetTab regression)', async () => {
  const res = await dispatch('getTabDocument', { tabId: 1 });
  assert.equal(res?.ok, true, res?.error || '');
  assert.match(String(res.html || ''), /<h1>One Piece<\/h1>/);
  assert.equal(res.url, DOC_URL);
});

test('getTabState matches the anime-loads built-in provider on its media pages', async () => {
  const res = await dispatch('getTabState', { tabId: 1 });
  assert.equal(res?.ok, true, res?.error || '');
  const ids = (res.matchingPlugins || []).map((p) => p.id);
  assert.ok(ids.includes('builtin-animeloads'), `matchingPlugins: ${ids.join(', ')}`);
  assert.ok(ids.includes('builtin-jsonld'), `matchingPlugins: ${ids.join(', ')}`);
  assert.ok(!ids.includes('builtin-serienstream'), 'serienstream must not match anime-loads.org');
});

test('getPlugins reports the JSON-LD built-in and the master flag', async () => {
  const res = await dispatch('getPlugins', {});
  assert.equal(res?.ok, true, res?.error || '');
  assert.equal(res.builtin?.id, 'builtin-jsonld');
  assert.equal(res.enableBuiltinJsonLd, true);
});