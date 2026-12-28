// StreamCatch Manifest V3 background service worker / event page (spec §3, §8, §9).
import { classifyStream, extractRelevantHeaders, parseContentRangeTotal, normalizeStreamUrl, mergeCandidate } from '../domain/streams.js';
import { DEFAULT_GLOBAL_FILTER, resolveEffectiveFilter, evaluateFilter } from '../domain/filters.js';
import { deriveFilename } from '../domain/naming.js';
import { COMPANION_HEADER, DEFAULT_PORT, validateDownloadJob } from '../domain/protocol.js';

const api = globalThis.browser ?? globalThis.chrome;

const DEFAULT_SETTINGS = {
  port: DEFAULT_PORT,
  defaultContainer: 'mkv',
  filenameTemplate: '{title}',
  connections: 8,
  useExtractor: true,
};

const tabStreams = new Map(); // tabId -> Map<normalizedUrl, candidate>
const pendingHeaders = new Map(); // requestId -> relevantHeaders

async function getSettings() {
  const res = await api.storage.local.get(['settings']);
  return { ...DEFAULT_SETTINGS, ...(res?.settings || {}) };
}

async function getFilterConfig() {
  const res = await api.storage.local.get(['filterConfig']);
  const cfg = res?.filterConfig || {};
  return {
    global: { ...DEFAULT_GLOBAL_FILTER, ...(cfg.global || {}) },
    domains: cfg.domains || {},
  };
}

function tabHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

async function companionFetch(path, options = {}) {
  const settings = await getSettings();
  const base = `http://127.0.0.1:${settings.port || DEFAULT_PORT}`;
  const resp = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      [COMPANION_HEADER]: '1',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `companion HTTP ${resp.status}`);
  }
  return data;
}

function recordCandidate(tabId, entry) {
  if (tabId < 0 || !entry?.url) return;
  const key = normalizeStreamUrl(entry.url);
  let bucket = tabStreams.get(tabId);
  if (!bucket) {
    bucket = new Map();
    tabStreams.set(tabId, bucket);
  }
  const now = Date.now();
  const existing = bucket.get(key);
  if (existing) {
    bucket.set(key, mergeCandidate(existing, { ...entry, lastSeen: now }));
  } else {
    bucket.set(key, {
      id: `s_${now.toString(36)}_${bucket.size}`,
      url: entry.url,
      streamType: entry.streamType,
      extension: entry.extension || '',
      contentType: entry.contentType || '',
      contentDisposition: entry.contentDisposition || '',
      sizeBytes: entry.sizeBytes || 0,
      durationSeconds: entry.durationSeconds || 0,
      headers: entry.headers || {},
      drm: Boolean(entry.drm),
      drmReason: entry.drmReason || null,
      variants: entry.variants || [],
      audioTracks: entry.audioTracks || [],
      subtitleTracks: entry.subtitleTracks || [],
      firstSeen: now,
      lastSeen: now,
    });
  }
  void updateTabBadge(tabId);
}

async function evaluateTabStreams(tabId, tabUrl) {
  const bucket = tabStreams.get(tabId);
  const all = bucket ? [...bucket.values()] : [];
  const cfg = await getFilterConfig();
  const host = tabHost(tabUrl);
  const effective = resolveEffectiveFilter(host, cfg);
  const hasManifest = all.some((c) => c.streamType === 'hls' || c.streamType === 'dash');

  const accepted = [];
  const filtered = [];
  for (const item of all) {
    const verdict = evaluateFilter(item, effective, { hasManifest });
    if (verdict.accepted) accepted.push(item);
    else filtered.push({ ...item, filterReason: verdict.reason });
  }
  accepted.sort((a, b) => b.lastSeen - a.lastSeen);
  filtered.sort((a, b) => b.lastSeen - a.lastSeen);
  return { accepted, filtered, effective, host };
}

async function updateTabBadge(tabId) {
  try {
    const tab = await api.tabs.get(tabId);
    if (!tab?.url) return;
    const { accepted } = await evaluateTabStreams(tabId, tab.url);
    const count = accepted.filter((c) => !c.drm).length;
    await api.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' });
    await api.action.setBadgeBackgroundColor({ tabId, color: '#0EA5E9' });
  } catch {
    // tab closed or restricted
  }
}

// Passive webRequest sniffing
if (api.webRequest) {
  const extraReq = ['requestHeaders'];
  const extraResp = ['responseHeaders'];
  // Chromium requires 'extraHeaders' to read Cookie/Origin/Referer
  try {
    if (globalThis.chrome && !globalThis.browser) {
      extraReq.push('extraHeaders');
      extraResp.push('extraHeaders');
    }
  } catch {
    // ignore
  }

  api.webRequest.onSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const hdrs = extractRelevantHeaders(details.requestHeaders);
      if (Object.keys(hdrs).length > 0) {
        pendingHeaders.set(details.requestId, hdrs);
      }
      const cls = classifyStream(details.url, '');
      if (cls) {
        recordCandidate(details.tabId, { url: details.url, ...cls, headers: hdrs });
      }
    },
    { urls: ['<all_urls>'] },
    extraReq,
  );

  api.webRequest.onHeadersReceived.addListener(
    (details) => {
      const hdrs = pendingHeaders.get(details.requestId) || {};
      pendingHeaders.delete(details.requestId);
      if (details.tabId < 0) return;

      let contentType = '';
      let sizeBytes = 0;
      let contentDisposition = '';
      for (const h of details.responseHeaders || []) {
        const name = (h.name || '').toLowerCase();
        if (name === 'content-type') contentType = h.value || '';
        else if (name === 'content-length') {
          const n = parseInt(h.value || '0', 10);
          if (n > sizeBytes) sizeBytes = n;
        } else if (name === 'content-range') {
          const total = parseContentRangeTotal(h.value || '');
          if (total && total > sizeBytes) sizeBytes = total;
        } else if (name === 'content-disposition') {
          contentDisposition = h.value || '';
        }
      }

      const cls = classifyStream(details.url, contentType);
      if (cls) {
        recordCandidate(details.tabId, {
          url: details.url,
          ...cls,
          contentType,
          contentDisposition,
          sizeBytes,
          headers: hdrs,
        });
      }
    },
    { urls: ['<all_urls>'] },
    extraResp,
  );
}

api.tabs.onRemoved.addListener((tabId) => {
  tabStreams.delete(tabId);
});

api.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabStreams.delete(tabId);
    void api.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }
});

async function probePageDom(tabId) {
  try {
    const results = await api.scripting.executeScript({
      target: { tabId },
      files: ['src/page/probe.js'],
    });
    return results?.[0]?.result || null;
  } catch {
    return null;
  }
}

async function resolveTargetTab(requestedTabId) {
  if (Number.isInteger(requestedTabId)) {
    try { return await api.tabs.get(requestedTabId); } catch { /* fall through */ }
  }
  const [active] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  return active || null;
}

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'getTabState': {
        const tab = await resolveTargetTab(msg.tabId);
        const settings = await getSettings();
        let companion = { ok: false };
        try { companion = await companionFetch('/status'); } catch (e) { companion = { ok: false, error: e.message }; }

        if (!tab) return { ok: true, tab: null, accepted: [], filtered: [], companion, settings };

        const pageMeta = await probePageDom(tab.id);
        if (pageMeta?.media) {
          for (const m of pageMeta.media) {
            const cls = classifyStream(m.url, m.contentType || '');
            if (cls) recordCandidate(tab.id, { url: m.url, ...cls, durationSeconds: m.durationSeconds || 0 });
          }
        }
        if (pageMeta?.tracks) {
          for (const t of pageMeta.tracks) {
            if (t.url) {
              recordCandidate(tab.id, {
                url: t.url,
                streamType: 'subtitle',
                extension: 'vtt',
                language: t.language || '',
                title: t.label || t.language || 'Subtitles',
              });
            }
          }
        }

        const evalRes = await evaluateTabStreams(tab.id, tab.url || '');
        const suggestedFilename = deriveFilename({
          pageMeta,
          tabTitle: tab.title || '',
          url: evalRes.accepted[0]?.url || tab.url || '',
          domain: evalRes.host,
          template: settings.filenameTemplate,
        });

        return {
          ok: true,
          tab: { id: tab.id, url: tab.url, title: tab.title },
          pageMeta,
          suggestedFilename,
          ...evalRes,
          companion,
          settings,
        };
      }

      case 'probeStream': {
        const res = await companionFetch('/probe', {
          method: 'POST',
          body: JSON.stringify({
            url: msg.url,
            headers: msg.headers || {},
            useExtractor: Boolean(msg.useExtractor),
          }),
        });
        if (msg.tabId && msg.url) {
          recordCandidate(msg.tabId, {
            url: msg.url,
            streamType: res.streamType || 'hls',
            drm: Boolean(res.drm),
            drmReason: res.drmReason || null,
            isLive: Boolean(res.isLive),
            durationSeconds: res.durationSeconds || 0,
            variants: res.variants || [],
            audioTracks: res.audioTracks || [],
            subtitleTracks: res.subtitleTracks || [],
          });
        }
        return res;
      }

      case 'startDownload': {
        const check = validateDownloadJob(msg.job);
        if (!check.valid) return { ok: false, error: check.error };
        const res = await companionFetch('/jobs', {
          method: 'POST',
          body: JSON.stringify(msg.job),
        });
        return { ok: true, ...res };
      }

      case 'getJobs':
        return { ok: true, ...(await companionFetch('/jobs')) };

      case 'stopJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/stop`, { method: 'POST', body: '{}' });

      case 'cancelJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/cancel`, { method: 'POST', body: '{}' });

      case 'deleteJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}`, { method: 'DELETE' });

      case 'getFilterConfig':
        return { ok: true, filterConfig: await getFilterConfig() };

      case 'saveFilterConfig':
        await api.storage.local.set({ filterConfig: msg.filterConfig });
        return { ok: true };

      case 'saveSettings': {
        const cur = await getSettings();
        const next = { ...cur, ...(msg.settings || {}) };
        await api.storage.local.set({ settings: next });
        return { ok: true, settings: next };
      }

      case 'openManager': {
        const qs = new URLSearchParams();
        if (msg.tabId) qs.set('tabId', String(msg.tabId));
        if (msg.view) qs.set('view', msg.view);
        if (msg.streamUrl) qs.set('stream', msg.streamUrl);
        const url = api.runtime.getURL(`src/ui/${msg.view === 'filters' ? 'filters.html' : 'manager.html'}?${qs}`);
        await api.tabs.create({ url });
        return { ok: true };
      }

      default:
        return { ok: false, error: `unknown message type: ${msg?.type}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});
