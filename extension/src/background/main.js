// StreamCatch Manifest V3 background service worker / event page (spec §3, §8, §9).
import { classifyStream, extractRelevantHeaders, parseContentRangeTotal, normalizeStreamUrl, mergeCandidate } from '../domain/streams.js';
import { sniffManifestText } from '../domain/manifests.js';
import {
  DEFAULT_GLOBAL_FILTER,
  resolveEffectiveFilter,
  evaluateFilter,
  shouldAutoDownload,
  findDuplicateJob,
  filterRequiresInternalProbe,
} from '../domain/filters.js';
import { deriveFilename, selectFilenameContext, samePageUrl } from '../domain/naming.js';
import { resolvePresetById, applyMediaPreset, resolveStreamMetadataPlan } from '../domain/templates.js';
import { exportBackupPayload, parseBackupPayload, applyBackup } from '../domain/backup.js';
import {
  BUILTIN_JSONLD_PLUGIN_META,
  findMatchingPlugins,
  sanitizeUserPlugins,
  sanitizeCatalogPreferencesMap,
  normalizeCatalogPreferences,
  extractPluginMetadata,
} from '../domain/plugins.js';
import { DEFAULT_PREFERENCES, pickPreferredVariant, pickPreferredTracks } from '../domain/preferences.js';
import { computeBadgeState, isDocumentNavigation, claimedUrlSetFromJobs, excludeClaimedStreams } from '../domain/badge.js';
import { COMPANION_HEADER, DEFAULT_PORT, validateDownloadJob, resolveEffectiveUserAgent } from '../domain/protocol.js';

const api = globalThis.browser ?? globalThis.chrome;
const NATIVE_HOST_NAME = 'io.github.hawkynt.streamcatch';

const DEFAULT_SETTINGS = {
  port: DEFAULT_PORT,
  defaultContainer: 'mkv',
  filenameTemplate: '{title}',
  cleanTitle: true,
  connections: 'auto',
  maxConnectionsPerHost: 'auto',
  maxConcurrentJobs: 3,
  userAgentMode: 'browser',
  customUserAgent: '',
  useExtractor: true,
  stripMetadata: true,
  defaultVideoTitle: '',
  defaultVideoLanguage: '',
  defaultAudioLanguages: [],
  defaultSubtitleLanguages: [],
  embedSourceUrl: true,
  defaultMetadataComment: '',
  defaultThumbnailMode: 'none',
  defaultThumbnailSaveSidecar: false,
  defaultPresetId: 'bilingual-de-en',
  enableMetadataLookup: true,
  enableBuiltinJsonLd: true,
  userPresets: [],
  userPlugins: [],
  catalogPreferences: {},
  preferences: {
    preferredResolutions: ['2160p', '1080p', '720p', '480p'],
    preferredAudioLanguages: ['deu', 'eng'],
    preferredSubtitleLanguages: ['deu', 'eng'],
    selectAllPreferredAudio: true,
    selectAllPreferredSubtitles: true,
  },
};

function applyUserAgentPolicy(headers, settings) {
  const out = { ...(headers || {}) };
  const reqUA = out['User-Agent'] || out['user-agent'] || '';
  delete out['User-Agent'];
  delete out['user-agent'];
  const effectiveUA = resolveEffectiveUserAgent({
    mode: settings?.userAgentMode || 'browser',
    browserUserAgent: globalThis.navigator?.userAgent || '',
    requestUserAgent: reqUA,
    customUserAgent: settings?.customUserAgent || '',
  });
  if (effectiveUA) out['User-Agent'] = effectiveUA;
  return out;
}

function buildTemplateSpec({ effective = {}, settings = {}, prefs = {}, domain = '', overrideAudioLangs = null } = {}) {
  const activePresetId = effective?.templatePresetId || settings?.defaultPresetId || '';
  const activePreset = activePresetId ? resolvePresetById(activePresetId, settings?.userPresets || []) : null;
  const audioLangs = (Array.isArray(overrideAudioLangs) && overrideAudioLangs.length > 0)
    ? overrideAudioLangs
    : ((Array.isArray(effective?.defaultAudioLanguages) && effective.defaultAudioLanguages.length > 0)
      ? effective.defaultAudioLanguages
      : (Array.isArray(settings?.defaultAudioLanguages) ? settings.defaultAudioLanguages : []));
  return {
    activePreset,
    templateSpec: {
      domain: domain || '',
      domainFilenameTemplate: effective?.filenameTemplate || '',
      globalFilenameTemplate: (settings?.filenameTemplate && settings.filenameTemplate !== '{title}') ? settings.filenameTemplate : '',
      defaultVideoLanguage: effective?.defaultVideoLanguage || settings?.defaultVideoLanguage || '',
      defaultAudioLanguages: audioLangs,
      defaultSubtitleLanguages: (Array.isArray(effective?.defaultSubtitleLanguages) && effective.defaultSubtitleLanguages.length > 0)
        ? effective.defaultSubtitleLanguages
        : (Array.isArray(settings?.defaultSubtitleLanguages) ? settings.defaultSubtitleLanguages : []),
      preferredAudioLanguages: prefs?.preferredAudioLanguages || [],
      ...(activePreset ? { movie: activePreset.movie, show: activePreset.show } : {}),
    },
  };
}

const tabStreams = new Map(); // tabId -> Map<normalizedUrl, candidate>
const tabUrls = new Map(); // tabId -> last known URL
const tabContextCache = new Map(); // tabId -> { tabTitle, pageUrl, domain, pageMeta }
const badgeFlashUntil = new Map(); // tabId -> epoch ms until green auto-flash ends
const pendingHeaders = new Map(); // requestId -> relevantHeaders
const autoQueuedUrls = new Set(); // normalized stream URLs already auto-queued
const autoQueuedFilenames = new Set(); // normalized "filename.container" keys already auto-queued
const autoInFlight = new Set(); // normalized stream URLs currently being probed for auto-download
const internalInspectInFlight = new Set(); // normalized stream URLs currently being first-block probed for filters
const internalInspectedUrls = new Set(); // normalized stream URLs already inspected for filter internals
const pageAutoChains = new Map(); // normalized pageUrl -> Promise serializing auto-downloads per page
const claimedStreams = new Map(); // normalized stream URL -> { jobId, tabId }
let lastKnownJobs = [];
const autoEvents = new Map(); // tabId -> { kind: 'queued'|'skipped'|'error', text, at }
let autostartPromise = null;
let hydratePromise = null;

function setAutoEvent(tabId, kind, text) {
  autoEvents.set(tabId, { kind, text, at: Date.now() });
}

function sessionKey(tabId) {
  return `tabStreams_${tabId}`;
}

async function persistTab(tabId) {
  if (!api.storage?.session) return;
  try {
    await ensureHydrated();
    const bucket = tabStreams.get(tabId);
    if (!bucket || bucket.size === 0) {
      await api.storage.session.remove(sessionKey(tabId));
    } else {
      await api.storage.session.set({
        [sessionKey(tabId)]: {
          url: tabUrls.get(tabId) || '',
          items: [...bucket.entries()],
        },
      });
    }
  } catch {
    // ignore storage quota/unavailable errors
  }
}

async function ensureHydrated() {
  if (!api.storage?.session) return;
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        const all = await api.storage.session.get(null);
        for (const [k, v] of Object.entries(all || {})) {
          if (!k.startsWith('tabStreams_') || !v || !Array.isArray(v.items)) continue;
          const tabId = parseInt(k.slice('tabStreams_'.length), 10);
          if (!Number.isInteger(tabId) || tabId < 0) continue;
          let bucket = tabStreams.get(tabId);
          if (!bucket) {
            bucket = new Map();
            tabStreams.set(tabId, bucket);
          }
          for (const [urlKey, item] of v.items) {
            if (!bucket.has(urlKey)) bucket.set(urlKey, item);
          }
          if (v.url && !tabUrls.has(tabId)) {
            tabUrls.set(tabId, v.url);
          }
        }
        if (Array.isArray(all?.autoQueuedUrls)) {
          for (const u of all.autoQueuedUrls) autoQueuedUrls.add(u);
        }
        if (Array.isArray(all?.autoQueuedFilenames)) {
          for (const f of all.autoQueuedFilenames) autoQueuedFilenames.add(f);
        }
        if (Array.isArray(all?.claimedStreams)) {
          for (const [u, info] of all.claimedStreams) {
            if (u && !claimedStreams.has(u)) claimedStreams.set(u, info || {});
          }
        }
      } catch {
        // ignore
      }
    })();
  }
  await hydratePromise;
}

void ensureHydrated();

async function ensureCompanionAutostart(port) {
  if (!api.runtime?.sendNativeMessage) return { ok: false, error: 'nativeMessaging unavailable' };
  if (autostartPromise) return autostartPromise;
  autostartPromise = (async () => {
    try {
      const resp = await api.runtime.sendNativeMessage(NATIVE_HOST_NAME, {
        cmd: 'ensure_running',
        port: port || DEFAULT_PORT,
      });
      return resp || { ok: false };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    } finally {
      autostartPromise = null;
    }
  })();
  return autostartPromise;
}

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

async function companionFetch(path, options = {}, allowAutostart = true) {
  const settings = await getSettings();
  const port = settings.port || DEFAULT_PORT;
  const base = `http://127.0.0.1:${port}`;
  const doFetch = () => fetch(`${base}${path}`, {
    ...options,
    headers: {
      [COMPANION_HEADER]: '1',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });

  let resp;
  try {
    resp = await doFetch();
  } catch (networkErr) {
    if (!allowAutostart) throw networkErr;
    const started = await ensureCompanionAutostart(port);
    if (!started?.ok) {
      throw new Error(started?.error || networkErr.message);
    }
    resp = await doFetch();
  }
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
    const cachedCtx = tabContextCache.get(tabId);
    bucket.set(key, {
      id: `s_${now.toString(36)}_${bucket.size}`,
      url: entry.url,
      streamType: entry.streamType,
      extension: entry.extension || '',
      confirmedByHeader: Boolean(entry.confirmedByHeader),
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
      detectedContext: cachedCtx ? { ...cachedCtx } : null,
      firstSeen: now,
      lastSeen: now,
    });
  }
  void persistTab(tabId);
  void updateTabBadge(tabId);
  void maybeInspectCandidateInternals(tabId, key);
  void maybeAutoDownload(tabId, key);
}

async function maybeInspectCandidateInternals(tabId, normUrl) {
  if (internalInspectInFlight.has(normUrl) || internalInspectedUrls.has(normUrl)) return;
  const bucket = tabStreams.get(tabId);
  const candidate = bucket?.get(normUrl);
  if (!candidate || candidate.drm || candidate.internalProbed) return;

  let pageUrl = candidate.detectedContext?.pageUrl || tabUrls.get(tabId) || '';
  if (!pageUrl) {
    try {
      const t = await api.tabs.get(tabId);
      pageUrl = t?.url || '';
    } catch {
      return;
    }
  }
  if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return;

  const evalState = await evaluateTabStreams(tabId, pageUrl, bucket);
  const req = filterRequiresInternalProbe(evalState.effective, candidate, {
    hasManifest: evalState.hasManifest,
    masterChildUrls: evalState.masterChildUrls,
  });
  if (!req.needsManifest && !req.needsSample) return;

  internalInspectInFlight.add(normUrl);
  if (tabStreams.get(tabId) === bucket) {
    bucket.set(normUrl, { ...candidate, probingInternals: true });
  }
  try {
    const settings = await getSettings();
    const probed = await companionFetch('/probe', {
      method: 'POST',
      body: JSON.stringify({
        url: candidate.url,
        headers: applyUserAgentPolicy(candidate.headers, settings),
        useExtractor: false,
        probeSample: Boolean(req.needsSample),
      }),
    }, false);
    if (probed?.ok) {
      internalInspectedUrls.add(normUrl);
      const latest = bucket.get(normUrl) || candidate;
      const merged = mergeCandidate(latest, {
        streamType: probed.streamType || latest.streamType,
        drm: Boolean(probed.drm),
        drmReason: probed.drmReason || null,
        isLive: Boolean(probed.isLive),
        sizeBytes: probed.sizeBytes || latest.sizeBytes,
        durationSeconds: probed.durationSeconds || probed.mediaInfo?.durationSeconds || latest.durationSeconds,
        variants: probed.variants?.length ? probed.variants : latest.variants,
        audioTracks: probed.audioTracks?.length ? probed.audioTracks : latest.audioTracks,
        subtitleTracks: probed.subtitleTracks?.length ? probed.subtitleTracks : latest.subtitleTracks,
        mediaInfo: probed.mediaInfo || latest.mediaInfo || null,
        internalProbed: true,
        probingInternals: false,
      });
      if (tabStreams.get(tabId) === bucket) {
        bucket.set(normUrl, merged);
        void persistTab(tabId);
        void updateTabBadge(tabId);
      }
      if (evalState.effective.autoDownload && !merged.drm && !merged.isLive) {
        void maybeAutoDownload(tabId, normUrl);
      }
    }
  } catch {
    if (tabStreams.get(tabId) === bucket) {
      const latest = bucket.get(normUrl);
      if (latest) bucket.set(normUrl, { ...latest, probingInternals: false });
    }
  } finally {
    internalInspectInFlight.delete(normUrl);
  }
}

async function persistAutoQueued() {
  if (!api.storage?.session) return;
  try {
    await api.storage.session.set({
      autoQueuedUrls: [...autoQueuedUrls].slice(-500),
      autoQueuedFilenames: [...autoQueuedFilenames].slice(-500),
      claimedStreams: [...claimedStreams.entries()].slice(-500),
    });
  } catch {
    // ignore
  }
}

function filenameDedupKey(filename, container) {
  const n = String(filename || '').trim().toLowerCase();
  const c = String(container || 'mkv').trim().toLowerCase();
  return n ? `${n}.${c}` : '';
}

async function claimStreamUrls(urls, jobId, tabId) {
  let changed = false;
  for (const raw of urls) {
    if (!raw) continue;
    const norm = normalizeStreamUrl(raw);
    claimedStreams.set(norm, { jobId: jobId || null, tabId: tabId ?? null });
    changed = true;
  }
  if (changed) {
    await persistAutoQueued();
    await refreshAllTabBadges();
  }
}

async function releaseClaimedByJobId(jobId) {
  if (!jobId) return;
  let changed = false;
  for (const [url, info] of [...claimedStreams.entries()]) {
    if (info?.jobId === jobId) {
      claimedStreams.delete(url);
      // Keep in autoQueuedUrls so cancelling an auto-download doesn't immediately re-auto-queue it
      autoQueuedUrls.add(url);
      changed = true;
    }
  }
  for (const j of lastKnownJobs) {
    if (j?.id === jobId) j.state = 'cancelled';
  }
  if (changed) {
    await persistAutoQueued();
    await refreshAllTabBadges();
  }
}

function syncClaimedFromJobs(jobs) {
  lastKnownJobs = Array.isArray(jobs) ? jobs : [];
  let changed = false;
  const stateById = new Map();
  for (const j of lastKnownJobs) {
    if (j?.id) stateById.set(j.id, j.state);
  }
  for (const [url, info] of [...claimedStreams.entries()]) {
    const st = info?.jobId ? stateById.get(info.jobId) : null;
    if (st === 'cancelled' || st === 'failed') {
      claimedStreams.delete(url);
      autoQueuedUrls.add(url);
      changed = true;
    }
  }
  if (changed) {
    void persistAutoQueued();
    void refreshAllTabBadges();
  }
}

async function refreshAllTabBadges() {
  try {
    const allTabs = await api.tabs.query({});
    await Promise.all(allTabs.map((t) => updateTabBadge(t.id)));
  } catch {
    // ignore
  }
}

async function showAutoDownloadToast(tabId, text) {
  try {
    await api.scripting.executeScript({
      target: { tabId },
      func: (message) => {
        try {
          let host = document.getElementById('__streamcatch_toast_host');
          if (!host) {
            host = document.createElement('div');
            host.id = '__streamcatch_toast_host';
            host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;';
            document.documentElement.appendChild(host);
          }
          const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
          const box = document.createElement('div');
          box.style.cssText = [
            'margin-top:8px',
            'padding:10px 14px',
            'border-radius:10px',
            'border-left:4px solid #16A34A',
            'background:rgba(15,23,42,0.94)',
            'color:#F8FAFC',
            'font:600 13px/1.35 system-ui,-apple-system,sans-serif',
            'box-shadow:0 10px 28px rgba(0,0,0,0.35)',
            'max-width:360px',
            'word-break:break-word',
            'opacity:0',
            'transform:translateY(8px)',
            'transition:opacity .18s ease, transform .18s ease',
          ].join(';');
          box.textContent = message;
          shadow.appendChild(box);
          requestAnimationFrame(() => {
            box.style.opacity = '1';
            box.style.transform = 'translateY(0)';
          });
          setTimeout(() => {
            box.style.opacity = '0';
            box.style.transform = 'translateY(8px)';
            setTimeout(() => box.remove(), 220);
          }, 4200);
        } catch {
          // ignore restricted DOM
        }
      },
      args: [text],
    });
  } catch {
    // ignore restricted pages
  }
}

async function flashAutoDownloadFeedback(tabId, label) {
  badgeFlashUntil.set(tabId, Date.now() + 4000);
  try {
    await api.action.setBadgeText({ tabId, text: '↓' });
    await api.action.setBadgeBackgroundColor({ tabId, color: '#16A34A' });
    if (api.action.setBadgeTextColor) {
      await api.action.setBadgeTextColor({ tabId, color: '#FFFFFF' }).catch(() => {});
    }
    if (api.action.setTitle) {
      await api.action.setTitle({ tabId, title: `StreamCatch — Auto-queued: ${label}` }).catch(() => {});
    }
  } catch {
    // tab closed
  }
  void showAutoDownloadToast(tabId, `⬇ StreamCatch auto-queued: ${label}`);
  setTimeout(() => {
    badgeFlashUntil.delete(tabId);
    void updateTabBadge(tabId);
  }, 4100);
}

async function maybeAutoDownload(tabId, normUrl) {
  if (autoQueuedUrls.has(normUrl) || autoInFlight.has(normUrl)) return;
  // Capture originating bucket, candidate, and tab context SYNCHRONOUSLY before any await so
  // fast clicks to the next page cannot overwrite the originating page's filename or stream.
  const initialBucket = tabStreams.get(tabId);
  let candidate = initialBucket?.get(normUrl);
  const initialCachedCtx = tabContextCache.get(tabId) ? { ...tabContextCache.get(tabId) } : null;

  await ensureHydrated();
  const bucket = initialBucket || tabStreams.get(tabId);
  if (!candidate) candidate = bucket?.get(normUrl);
  if (!candidate || candidate.drm || candidate.isLive) return;

  let tab = null;
  try { tab = await api.tabs.get(tabId); } catch { /* tab may have closed */ }

  const originSnapshot = selectFilenameContext(
    candidate.detectedContext || initialCachedCtx,
    tab?.url && /^https?:\/\//i.test(tab.url)
      ? { tabTitle: tab.title || '', pageUrl: tab.url, domain: tabHost(tab.url), pageMeta: null }
      : null,
  );
  if (!originSnapshot.pageUrl || !/^https?:\/\//i.test(originSnapshot.pageUrl)) return;

  const cfg = await getFilterConfig();
  const host = originSnapshot.domain || tabHost(originSnapshot.pageUrl);
  const effective = resolveEffectiveFilter(host, cfg);
  if (!effective.autoDownload) return;

  // Pre-filter before spending a companion probe call
  const evalPre = await evaluateTabStreams(tabId, originSnapshot.pageUrl, bucket);
  const preVerdict = shouldAutoDownload(candidate, effective, {
    hasManifest: evalPre.hasManifest,
    masterChildUrls: evalPre.masterChildUrls,
  }, autoQueuedUrls);
  if (!preVerdict.auto) {
    if (preVerdict.reason && preVerdict.reason !== 'already queued' && preVerdict.reason !== 'auto-download disabled') {
      setAutoEvent(tabId, 'skipped', `Auto skipped: ${preVerdict.reason}`);
    }
    return;
  }

  autoInFlight.add(normUrl);
  const pageKey = normalizeStreamUrl(originSnapshot.pageUrl);
  const prevChain = pageAutoChains.get(pageKey) || Promise.resolve();
  let releaseChain;
  const myTurn = new Promise((resolve) => { releaseChain = resolve; });
  const nextChain = prevChain.then(() => myTurn, () => myTurn);
  pageAutoChains.set(pageKey, nextChain);

  try {
    await prevChain.catch(() => {});
    if (autoQueuedUrls.has(normUrl)) return;

    // Re-check after waiting for any earlier stream on the same page (e.g. master vs child playlist)
    const evalAfterWait = await evaluateTabStreams(tabId, originSnapshot.pageUrl, bucket);
    const waitVerdict = shouldAutoDownload(candidate, effective, {
      hasManifest: evalAfterWait.hasManifest,
      masterChildUrls: evalAfterWait.masterChildUrls,
    }, autoQueuedUrls);
    if (!waitVerdict.auto) {
      if (waitVerdict.reason && waitVerdict.reason !== 'already queued') {
        setAutoEvent(tabId, 'skipped', `Auto skipped: ${waitVerdict.reason}`);
      }
      return;
    }

    const settingsForProbe = await getSettings();
    const needsSampleProbe = Boolean(
      (Array.isArray(effective.allowedVideoCodecs) && effective.allowedVideoCodecs.length > 0)
      || (Array.isArray(effective.allowedAudioCodecs) && effective.allowedAudioCodecs.length > 0)
      || Number(effective.minBitrateKbps) > 0
      || Number(effective.minAudioChannels) > 0,
    );
    // Probe HLS/DASH manifests (and first-block sample when codec/bitrate/channel filters are active)
    if (
      ((candidate.streamType === 'hls' || candidate.streamType === 'dash') && (!candidate.variants || candidate.variants.length === 0))
      || (needsSampleProbe && !candidate.mediaInfo)
    ) {
      const probed = await companionFetch('/probe', {
        method: 'POST',
        body: JSON.stringify({
          url: candidate.url,
          headers: applyUserAgentPolicy(candidate.headers, settingsForProbe),
          useExtractor: false,
          probeSample: needsSampleProbe,
        }),
      });
      if (probed?.ok) {
        candidate = mergeCandidate(candidate, {
          streamType: probed.streamType || candidate.streamType,
          drm: Boolean(probed.drm),
          drmReason: probed.drmReason || null,
          isLive: Boolean(probed.isLive),
          durationSeconds: probed.durationSeconds || candidate.durationSeconds,
          variants: probed.variants || [],
          audioTracks: probed.audioTracks || [],
          subtitleTracks: probed.subtitleTracks || [],
          mediaInfo: probed.mediaInfo || candidate.mediaInfo || null,
        });
        // Only update the tab's current bucket if it hasn't navigated away
        if (tabStreams.get(tabId) === bucket) {
          bucket.set(normUrl, candidate);
          void persistTab(tabId);
        }
      }
    }

    const evalPost = await evaluateTabStreams(tabId, originSnapshot.pageUrl, bucket);
    const postVerdict = shouldAutoDownload(candidate, effective, {
      hasManifest: evalPost.hasManifest,
      masterChildUrls: evalPost.masterChildUrls,
    }, autoQueuedUrls);
    if (!postVerdict.auto) {
      setAutoEvent(tabId, 'skipped', `Auto skipped: ${postVerdict.reason}`);
      return;
    }

    const settings = await getSettings();
    const prefs = {
      ...DEFAULT_PREFERENCES,
      ...(settings.preferences || {}),
      ...(Array.isArray(effective.preferredResolutions) && effective.preferredResolutions.length ? { preferredResolutions: effective.preferredResolutions } : {}),
      ...(Array.isArray(effective.preferredAudioLanguages) && effective.preferredAudioLanguages.length ? { preferredAudioLanguages: effective.preferredAudioLanguages } : {}),
    };
    const best = pickPreferredVariant(candidate.variants || [], prefs);
    const pickedAudio = pickPreferredTracks(candidate.audioTracks || [], prefs.preferredAudioLanguages, {
      selectAllMatching: prefs.selectAllPreferredAudio !== false,
    });
    const pickedSubs = pickPreferredTracks(candidate.subtitleTracks || [], prefs.preferredSubtitleLanguages, {
      selectAllMatching: prefs.selectAllPreferredSubtitles !== false,
    });

    // Only query live DOM if the tab is STILL on the exact originating page URL
    let liveCtx = null;
    try {
      const liveTab = await api.tabs.get(tabId);
      if (liveTab?.url) {
        if (samePageUrl(originSnapshot.pageUrl, liveTab.url)) {
          const domMeta = originSnapshot.pageMeta || await probePageDom(tabId);
          // Re-verify URL didn't change while probePageDom was executing
          if (!domMeta?.pageUrl || samePageUrl(domMeta.pageUrl, liveTab.url)) {
            liveCtx = { tabTitle: liveTab.title || '', pageUrl: liveTab.url, domain: tabHost(liveTab.url), pageMeta: domMeta };
          }
        }
      }
    } catch {
      // tab closed or navigated
    }
    const finalCtx = selectFilenameContext(originSnapshot, liveCtx);

    const container = settings.defaultContainer || 'mkv';
    let filename = deriveFilename({
      pageMeta: finalCtx.pageMeta,
      tabTitle: finalCtx.tabTitle,
      pageUrl: finalCtx.pageUrl,
      url: candidate.url,
      resolution: best?.height ? `${best.height}p` : (candidate.mediaInfo?.height ? `${candidate.mediaInfo.height}p` : ''),
      vcodec: best?.codecs || candidate.mediaInfo?.vcodec || '',
      acodec: pickedAudio[0]?.codec || candidate.mediaInfo?.acodec || best?.codecs || '',
      channels: pickedAudio[0]?.channels || candidate.mediaInfo?.channels || '',
      lang: pickedAudio[0]?.language || '',
      container,
      cleanTitle: settings.cleanTitle !== false,
      domain: finalCtx.domain || host,
      template: effective.filenameTemplate || settings.filenameTemplate,
    });

    const resolvedThumbUrl = finalCtx.pageMeta?.thumbnailUrl || '';
    const { activePreset, templateSpec } = buildTemplateSpec({
      effective,
      settings,
      prefs,
      domain: finalCtx.domain || host,
    });

    // Apply local default languages & initial template immediately so the download starts right away
    // into a temporary staging file while companion resolves online metadata & first-block ffprobe in parallel.
    const plan = resolveStreamMetadataPlan({
      resolvedMeta: null,
      preset: activePreset,
      domainRule: effective,
      settings,
      audioTracks: pickedAudio,
      subtitleTracks: pickedSubs,
      fallbackFilename: filename,
      container,
      mediaInfo: candidate.mediaInfo || null,
      domain: finalCtx.domain || host,
      resolution: best?.height ? `${best.height}p` : '',
      vcodec: best?.codecs || candidate.mediaInfo?.vcodec || '',
      acodec: pickedAudio[0]?.codec || candidate.mediaInfo?.acodec || '',
      channels: pickedAudio[0]?.channels || candidate.mediaInfo?.channels || '',
    });
    filename = plan.filename || filename;
    const containerTitle = plan.containerTitle || filename;
    const videoTitle = plan.videoTitle;
    const videoLanguage = plan.videoLanguage || '';
    const videoAudioLanguage = plan.videoAudioLanguage || '';
    const videoAudioTitle = plan.videoAudioTitle;
    const finalAudio = plan.audioTracks;
    const finalSubs = plan.subtitleTracks;

    const metadataQuery = {
      title: finalCtx.pageMeta?.videoTitle || finalCtx.pageMeta?.ogTitle || finalCtx.tabTitle || filename,
      pageUrl: finalCtx.pageUrl || '',
      online: settings.enableMetadataLookup !== false,
    };

    const job = {
      sourceUrl: candidate.url,
      auto: true,
      container,
      filename,
      connections: settings.connections ?? 'auto',
      headers: applyUserAgentPolicy(candidate.headers, settings),
      pageHost: finalCtx.domain || host,
      hosterHost: tabHost(candidate.headers?.Referer || candidate.headers?.Origin || '') || finalCtx.domain || host,
      faviconUrl: finalCtx.favIconUrl || tab?.favIconUrl || '',
      video: {
        url: best?.url || candidate.url,
        type: best?.type || candidate.streamType || 'progressive',
        initUrl: best?.initUrl,
        segments: best?.segments,
        drm: candidate.drm,
      },
      audio: finalAudio,
      subtitles: finalSubs,
      ...(videoLanguage ? { videoLanguage } : {}),
      ...(videoAudioLanguage ? { videoAudioLanguage } : {}),
      ...(videoAudioTitle !== undefined ? { videoAudioTitle } : {}),
      metadataQuery,
      templateSpec,
      metadata: {
        stripExisting: settings.stripMetadata !== false,
        title: containerTitle,
        videoTitle,
        sourceUrl: finalCtx.pageUrl || candidate.url,
        embedSourceUrl: settings.embedSourceUrl !== false,
        comment: settings.defaultMetadataComment || '',
      },
      ...(settings.defaultThumbnailMode && settings.defaultThumbnailMode !== 'none'
        ? {
            thumbnail: {
              mode: settings.defaultThumbnailMode,
              url: resolvedThumbUrl,
              fallbackGenerate: true,
              timestampSeconds: 5,
              embed: true,
              saveSidecar: Boolean(settings.defaultThumbnailSaveSidecar),
            },
          }
        : {}),
    };
    const check = validateDownloadJob(job);
    if (!check.valid) {
      setAutoEvent(tabId, 'error', `Auto refused: ${check.error}`);
      return;
    }

    const relatedUrls = [
      candidate.url,
      best?.url,
      ...((candidate.variants || []).map((v) => v?.url)),
    ].filter(Boolean).map(normalizeStreamUrl);
    const fKey = filenameDedupKey(filename, container);

    // Local deduplication against already-queued URLs, filenames, and known companion jobs
    if (
      relatedUrls.some((u) => autoQueuedUrls.has(u))
      || (fKey && autoQueuedFilenames.has(fKey))
      || findDuplicateJob(job, lastKnownJobs, { includeDone: true })
    ) {
      for (const u of relatedUrls) autoQueuedUrls.add(u);
      await persistAutoQueued();
      setAutoEvent(tabId, 'skipped', `Auto skipped: already queued (${filename}.${container})`);
      return;
    }

    const addedUrls = relatedUrls.filter((u) => !autoQueuedUrls.has(u));
    const addedName = Boolean(fKey && !autoQueuedFilenames.has(fKey));
    for (const u of addedUrls) autoQueuedUrls.add(u);
    if (addedName) autoQueuedFilenames.add(fKey);
    let created;
    try {
      created = await companionFetch('/jobs', { method: 'POST', body: JSON.stringify(job) });
    } catch (postErr) {
      for (const u of addedUrls) autoQueuedUrls.delete(u);
      if (addedName) autoQueuedFilenames.delete(fKey);
      throw postErr;
    }
    if (created?.job) {
      lastKnownJobs = [created.job, ...lastKnownJobs.filter((j) => j?.id !== created.job.id)];
    }
    if (created?.deduplicated) {
      await claimStreamUrls(relatedUrls, created?.job?.id, tabId);
      setAutoEvent(tabId, 'skipped', `Auto skipped: ${created.reason || 'already queued'}`);
      return;
    }
    await claimStreamUrls(relatedUrls, created?.job?.id, tabId);
    if (tabStreams.get(tabId) === bucket) {
      bucket.set(normUrl, mergeCandidate(candidate, { autoQueued: true }));
      void persistTab(tabId);
    }
    setAutoEvent(tabId, 'queued', `Auto-queued ${filename}.${container}`);
    void flashAutoDownloadFeedback(tabId, `${filename}.${container}`);
  } catch (err) {
    setAutoEvent(tabId, 'error', `Auto error: ${err?.message || String(err)}`);
  } finally {
    autoInFlight.delete(normUrl);
    releaseChain();
    if (pageAutoChains.get(pageKey) === nextChain) {
      pageAutoChains.delete(pageKey);
    }
  }
}

async function triggerAutoForTab(tabId) {
  await ensureHydrated();
  const bucket = tabStreams.get(tabId);
  if (!bucket || bucket.size === 0) return;
  for (const normUrl of bucket.keys()) {
    await maybeAutoDownload(tabId, normUrl);
  }
}

async function evaluateTabStreams(tabId, tabUrl, explicitBucket = null) {
  await ensureHydrated();
  const bucket = explicitBucket || tabStreams.get(tabId);
  const all = bucket ? [...bucket.values()] : [];
  const cfg = await getFilterConfig();
  const host = tabHost(tabUrl);
  const effective = resolveEffectiveFilter(host, cfg);
  const hasManifest = all.some((c) => c.streamType === 'hls' || c.streamType === 'dash');
  const masterChildUrls = new Set();
  for (const c of all) {
    if ((c.streamType === 'hls' || c.streamType === 'dash') && Array.isArray(c.variants) && c.variants.length > 0) {
      for (const v of c.variants) {
        if (v?.url && normalizeStreamUrl(v.url) !== normalizeStreamUrl(c.url)) {
          masterChildUrls.add(v.url);
          masterChildUrls.add(normalizeStreamUrl(v.url));
        }
      }
      for (const a of c.audioTracks || []) {
        if (a?.url && normalizeStreamUrl(a.url) !== normalizeStreamUrl(c.url)) {
          masterChildUrls.add(a.url);
          masterChildUrls.add(normalizeStreamUrl(a.url));
        }
      }
    }
  }

  const accepted = [];
  const filtered = [];
  for (const item of all) {
    const verdict = evaluateFilter(item, effective, { hasManifest, masterChildUrls });
    if (verdict.accepted) accepted.push(item);
    else filtered.push({ ...item, filterReason: verdict.reason });
  }
  accepted.sort((a, b) => b.lastSeen - a.lastSeen);
  filtered.sort((a, b) => b.lastSeen - a.lastSeen);
  const claimedSet = claimedUrlSetFromJobs(lastKnownJobs, claimedStreams);
  const visibleAccepted = excludeClaimedStreams(accepted, claimedSet);
  return { accepted: visibleAccepted, filtered, effective, host, hasManifest, masterChildUrls };
}

async function updateTabBadge(tabId) {
  try {
    await ensureHydrated();
    if ((badgeFlashUntil.get(tabId) || 0) > Date.now()) return;
    const tab = await api.tabs.get(tabId);
    if (!tab?.url) return;
    tabUrls.set(tabId, tab.url);
    const { accepted } = await evaluateTabStreams(tabId, tab.url);
    const badge = computeBadgeState(accepted);
    await api.action.setBadgeText({ tabId, text: badge.text });
    await api.action.setBadgeBackgroundColor({ tabId, color: badge.color });
    if (api.action.setBadgeTextColor) {
      await api.action.setBadgeTextColor({ tabId, color: badge.textColor }).catch(() => {});
    }
    if (api.action.setTitle) {
      await api.action.setTitle({ tabId, title: badge.title }).catch(() => {});
    }
  } catch {
    // tab closed or restricted
  }
}

async function scanTabDomAndBadge(tabId, url) {
  if (!url || !/^https?:\/\//i.test(url)) return;
  const pageMeta = await probePageDom(tabId);
  // Guard against fast navigation while probePageDom was in flight
  if (tabUrls.get(tabId) && !samePageUrl(tabUrls.get(tabId), url)) return;
  if (pageMeta?.pageUrl && !samePageUrl(pageMeta.pageUrl, url)) return;
  const existingCtx = tabContextCache.get(tabId);
  tabContextCache.set(tabId, {
    tabTitle: existingCtx?.pageUrl === url ? (existingCtx.tabTitle || '') : '',
    pageUrl: url,
    domain: tabHost(url),
    pageMeta: pageMeta || (existingCtx?.pageUrl === url ? existingCtx.pageMeta : null),
  });
  if (pageMeta?.media) {
    for (const m of pageMeta.media) {
      const cls = classifyStream(m.url, m.contentType || '');
      if (cls) recordCandidate(tabId, { url: m.url, ...cls, durationSeconds: m.durationSeconds || 0 });
    }
  }
  if (pageMeta?.tracks) {
    for (const t of pageMeta.tracks) {
      if (t.url) {
        recordCandidate(tabId, {
          url: t.url,
          streamType: 'subtitle',
          extension: 'vtt',
          language: t.language || '',
          title: t.label || t.language || 'Subtitles',
        });
      }
    }
  }
  await updateTabBadge(tabId);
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
      const fallbackRef = details.documentUrl || details.initiator;
      if (!hdrs.Referer && fallbackRef && /^https?:\/\//i.test(fallbackRef)) {
        hdrs.Referer = fallbackRef;
      }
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
      let contentRange = '';
      for (const h of details.responseHeaders || []) {
        const name = (h.name || '').toLowerCase();
        if (name === 'content-type') contentType = h.value || '';
        else if (name === 'content-length') {
          const n = parseInt(h.value || '0', 10);
          if (n > sizeBytes) sizeBytes = n;
        } else if (name === 'content-range') {
          contentRange = h.value || '';
          const total = parseContentRangeTotal(contentRange);
          if (total && total > sizeBytes) sizeBytes = total;
        } else if (name === 'content-disposition') {
          contentDisposition = h.value || '';
        }
      }

      const cls = classifyStream(details.url, contentType, { contentDisposition, contentRange });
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
  tabUrls.delete(tabId);
  tabContextCache.delete(tabId);
  badgeFlashUntil.delete(tabId);
  void persistTab(tabId);
});

api.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const prev = tabUrls.get(tabId);
    tabUrls.set(tabId, changeInfo.url);
    if (isDocumentNavigation(prev, changeInfo.url)) {
      tabStreams.delete(tabId);
      badgeFlashUntil.delete(tabId);
      tabContextCache.set(tabId, {
        tabTitle: changeInfo.title || '',
        pageUrl: changeInfo.url,
        domain: tabHost(changeInfo.url),
        favIconUrl: changeInfo.favIconUrl || tab?.favIconUrl || '',
        pageMeta: null,
      });
      void persistTab(tabId);
      void api.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    } else {
      void updateTabBadge(tabId);
    }
  }
  if ((changeInfo.title || changeInfo.favIconUrl) && tab?.url) {
    const cur = tabContextCache.get(tabId);
    tabContextCache.set(tabId, {
      tabTitle: changeInfo.title || cur?.tabTitle || tab.title || '',
      pageUrl: tab.url,
      domain: tabHost(tab.url),
      favIconUrl: changeInfo.favIconUrl || tab.favIconUrl || (cur?.pageUrl === tab.url ? cur.favIconUrl : '') || '',
      pageMeta: cur?.pageUrl === tab.url ? cur.pageMeta : null,
    });
  }
  if (changeInfo.status === 'complete' && tab?.url) {
    tabUrls.set(tabId, tab.url);
    const cur = tabContextCache.get(tabId);
    tabContextCache.set(tabId, {
      tabTitle: tab.title || cur?.tabTitle || '',
      pageUrl: tab.url,
      domain: tabHost(tab.url),
      favIconUrl: tab.favIconUrl || (cur?.pageUrl === tab.url ? cur.favIconUrl : '') || '',
      pageMeta: cur?.pageUrl === tab.url ? cur.pageMeta : null,
    });
    void scanTabDomAndBadge(tabId, tab.url);
  }
});

api.tabs.onActivated.addListener(({ tabId }) => {
  void (async () => {
    await ensureHydrated();
    try {
      const tab = await api.tabs.get(tabId);
      if (!tab?.url) return;
      const bucket = tabStreams.get(tabId);
      if (!bucket || bucket.size === 0) {
        await scanTabDomAndBadge(tabId, tab.url);
      } else {
        await updateTabBadge(tabId);
      }
    } catch {
      // ignore
    }
  })();
});

async function registerManifestSniffers() {
  if (!api.scripting?.registerContentScripts) return;
  try {
    const existing = await api.scripting.getRegisteredContentScripts();
    const ids = new Set(existing.map((s) => s.id));
    const toAdd = [];
    if (!ids.has('sc-sniffer-main')) {
      toAdd.push({
        id: 'sc-sniffer-main',
        js: ['src/page/sniffer.js'],
        matches: ['http://*/*', 'https://*/*'],
        allFrames: true,
        runAt: 'document_start',
        world: 'MAIN',
      });
    }
    if (!ids.has('sc-sniffer-relay')) {
      toAdd.push({
        id: 'sc-sniffer-relay',
        js: ['src/page/relay.js'],
        matches: ['http://*/*', 'https://*/*'],
        allFrames: true,
        runAt: 'document_start',
        world: 'ISOLATED',
      });
    }
    if (toAdd.length > 0) {
      await api.scripting.registerContentScripts(toAdd);
    }
  } catch {
    // fallback silently to webRequest-only detection if a browser rejects dynamic registration
  }
}

void registerManifestSniffers();
api.runtime.onInstalled?.addListener(() => void registerManifestSniffers());
api.runtime.onStartup?.addListener(() => void registerManifestSniffers());

async function probePageDom(tabId) {
  try {
    const results = await api.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['src/page/probe.js'],
    });
    if (!Array.isArray(results) || results.length === 0) return null;
    // Prefer top frame (frameId === 0) for page title metadata, aggregate media/tracks across all iframes
    const top = results.find((r) => r.frameId === 0)?.result || results[0]?.result || {};
    const media = [];
    const tracks = [];
    const seen = new Set();
    for (const r of results) {
      const val = r?.result;
      if (!val) continue;
      for (const m of val.media || []) {
        if (m?.url && !seen.has(m.url)) { seen.add(m.url); media.push(m); }
      }
      for (const t of val.tracks || []) {
        if (t?.url && !seen.has(t.url)) { seen.add(t.url); tracks.push(t); }
      }
    }
    return {
      pageUrl: top.pageUrl || '',
      videoTitle: top.videoTitle || '',
      ogTitle: top.ogTitle || '',
      twitterTitle: top.twitterTitle || '',
      heading: top.heading || '',
      thumbnailUrl: top.thumbnailUrl || '',
      media,
      tracks,
    };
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

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'sniffedManifest': {
        const tabId = sender?.tab?.id;
        if (!Number.isInteger(tabId) || tabId < 0) return { ok: false };
        const parsed = sniffManifestText(msg.text, msg.url);
        if (!parsed) return { ok: false };
        const hdrs = {};
        if (msg.frameUrl && /^https?:\/\//i.test(msg.frameUrl)) {
          hdrs.Referer = msg.frameUrl;
          try { hdrs.Origin = new URL(msg.frameUrl).origin; } catch { /* ignore */ }
        }
        recordCandidate(tabId, {
          url: msg.url,
          streamType: parsed.streamType,
          extension: parsed.streamType === 'hls' ? 'm3u8' : 'mpd',
          confirmedByHeader: true,
          drm: Boolean(parsed.drm),
          drmReason: parsed.drmReason || null,
          isLive: Boolean(parsed.isLive),
          durationSeconds: parsed.durationSeconds || 0,
          variants: parsed.variants || [],
          audioTracks: parsed.audioTracks || [],
          subtitleTracks: parsed.subtitleTracks || [],
          headers: hdrs,
        });
        return { ok: true };
      }

      case 'getTabState': {
        const tab = await resolveTargetTab(msg.tabId);
        const settings = await getSettings();
        let companion = { ok: false };
        try {
          companion = await companionFetch('/status');
          if (companion?.ok) {
            const jRes = await companionFetch('/jobs', {}, false);
            if (jRes?.jobs) syncClaimedFromJobs(jRes.jobs);
          }
        } catch (e) { companion = { ok: false, error: e.message }; }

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
        const primary = evalRes.accepted[0];
        const primaryVar = primary?.variants?.[0];
        const primaryAud = primary?.audioTracks?.[0];
        const suggestedFilename = deriveFilename({
          pageMeta,
          tabTitle: tab.title || '',
          pageUrl: tab.url || '',
          url: primary?.url || tab.url || '',
          resolution: primaryVar?.height ? `${primaryVar.height}p` : '',
          vcodec: primaryVar?.codecs || '',
          acodec: primaryAud?.codec || primaryVar?.codecs || '',
          channels: primaryAud?.channels || '',
          lang: primaryAud?.language || '',
          container: settings.defaultContainer || 'mkv',
          cleanTitle: settings.cleanTitle !== false,
          domain: evalRes.host,
          template: evalRes.effective?.filenameTemplate || settings.filenameTemplate,
        });

        const matchingPlugins = findMatchingPlugins(
          tab.url || '',
          sanitizeUserPlugins(settings.userPlugins),
          { includeBuiltin: settings.enableBuiltinJsonLd !== false },
        ).map((p) => ({
          id: p.id,
          name: p.name,
          version: p.version || '1.0.0',
          builtin: Boolean(p.builtin),
          matches: p.matches || [],
        }));

        return {
          ok: true,
          tab: { id: tab.id, url: tab.url, title: tab.title, favIconUrl: tab.favIconUrl || '' },
          pageMeta,
          suggestedFilename,
          matchingPlugins,
          autoEvent: autoEvents.get(tab.id) || null,
          ...evalRes,
          companion,
          settings,
        };
      }

      case 'probeStream': {
        const settings = await getSettings();
        const res = await companionFetch('/probe', {
          method: 'POST',
          body: JSON.stringify({
            url: msg.url,
            headers: applyUserAgentPolicy(msg.headers, settings),
            useExtractor: Boolean(msg.useExtractor),
            probeSample: Boolean(msg.probeSample),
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
            mediaInfo: res.mediaInfo || null,
          });
        }
        return res;
      }

      case 'lookupMetadata':
        return await companionFetch('/metadata/lookup', {
          method: 'POST',
          body: JSON.stringify(msg.payload || {}),
        });

      case 'directDownload': {
        if (!msg.url || msg.drm) {
          return { ok: false, error: msg.drm ? 'DRM-protected streams cannot be downloaded' : 'missing url' };
        }
        const safeName = String(msg.filename || 'stream').replace(/[<>:"/\\|?*]+/g, '-').replace(/^\.+/, '') || 'stream';
        const ext = String(msg.extension || 'mp4').replace(/[^a-z0-9]/gi, '') || 'mp4';
        const downloadId = await api.downloads.download({
          url: msg.url,
          filename: `${safeName}.${ext}`,
          saveAs: false,
        });
        await claimStreamUrls([msg.url], `browser_${downloadId}`, msg.tabId);
        return { ok: true, downloadId };
      }

      case 'startDownload': {
        const [settings, filterCfg] = await Promise.all([getSettings(), getFilterConfig()]);
        let tabFav = msg.job?.faviconUrl || '';
        let tabPageHost = msg.job?.pageHost || '';
        let tabUrl = msg.job?.metadata?.sourceUrl || '';
        let tabTitle = '';
        if (Number.isInteger(msg.tabId)) {
          try {
            const t = await api.tabs.get(msg.tabId);
            if (!tabFav && t?.favIconUrl) tabFav = t.favIconUrl;
            if (!tabPageHost && t?.url) tabPageHost = tabHost(t.url);
            if (!tabUrl && t?.url) tabUrl = t.url;
            if (t?.title) tabTitle = t.title;
          } catch {
            // ignore
          }
        }
        const refHost = tabHost(msg.job?.headers?.Referer || msg.job?.headers?.Origin || '');
        const effectiveHost = tabPageHost || refHost || tabHost(msg.job?.sourceUrl || '');
        const effective = resolveEffectiveFilter(effectiveHost, filterCfg);
        const prefs = {
          ...DEFAULT_PREFERENCES,
          ...(settings.preferences || {}),
          ...(Array.isArray(effective.preferredAudioLanguages) && effective.preferredAudioLanguages.length
            ? { preferredAudioLanguages: effective.preferredAudioLanguages }
            : {}),
        };
        const { templateSpec } = buildTemplateSpec({
          effective,
          settings,
          prefs,
          domain: effectiveHost,
        });
        const wantLookup = settings.enableMetadataLookup !== false && !msg.job?.resolvedMeta && !msg.job?.metadataQuery;
        const payload = {
          ...msg.job,
          ...(tabFav ? { faviconUrl: tabFav } : {}),
          ...(tabPageHost ? { pageHost: tabPageHost } : {}),
          ...(refHost && !msg.job?.hosterHost ? { hosterHost: refHost } : {}),
          ...(!msg.job?.templateSpec ? { templateSpec } : {}),
          ...(wantLookup ? {
            metadataQuery: {
              title: tabTitle || msg.job?.filename || '',
              pageUrl: tabUrl || '',
              online: true,
            },
          } : {}),
          headers: applyUserAgentPolicy(msg.job?.headers, settings),
        };
        const check = validateDownloadJob(payload);
        if (!check.valid) return { ok: false, error: check.error };
        const res = await companionFetch('/jobs', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (res?.job) {
          lastKnownJobs = [res.job, ...lastKnownJobs.filter((j) => j?.id !== res.job.id)];
        }
        await claimStreamUrls([payload.sourceUrl, payload.video?.url], res?.job?.id, msg.tabId);
        return { ok: true, ...res };
      }

      case 'setJobConnections':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/connections`, {
          method: 'POST',
          body: JSON.stringify({ connections: msg.connections }),
        });

      case 'updateJobMetadata':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/metadata`, {
          method: 'POST',
          body: JSON.stringify(msg.updates || {}),
        });

      case 'updateCompanionSettings':
        return await companionFetch('/settings', {
          method: 'POST',
          body: JSON.stringify(msg.settings || {}),
        });

      case 'getAllTabsStreams': {
        await ensureHydrated();
        const settings = await getSettings();
        const tabs = await api.tabs.query({});
        const items = [];
        for (const t of tabs) {
          if (!t?.url || !/^https?:\/\//i.test(t.url)) continue;
          const ev = await evaluateTabStreams(t.id, t.url);
          const downloadable = ev.accepted.filter((c) => !c.drm);
          if (downloadable.length === 0 && ev.accepted.length === 0) continue;
          const primary = downloadable[0] || ev.accepted[0];
          const primaryVar = primary?.variants?.[0];
          const suggestedFilename = deriveFilename({
            tabTitle: t.title || '',
            pageUrl: t.url || '',
            url: primary?.url || t.url || '',
            resolution: primaryVar?.height ? `${primaryVar.height}p` : '',
            vcodec: primaryVar?.codecs || '',
            container: settings.defaultContainer || 'mkv',
            cleanTitle: settings.cleanTitle !== false,
            domain: ev.host,
            template: ev.effective?.filenameTemplate || settings.filenameTemplate,
          });
          items.push({
            tabId: t.id,
            title: t.title || ev.host,
            url: t.url,
            host: ev.host,
            suggestedFilename,
            autoDownload: Boolean(ev.effective?.autoDownload),
            effective: ev.effective,
            accepted: ev.accepted,
          });
        }
        return { ok: true, tabs: items, settings };
      }

      case 'toggleDomainAutoDownload': {
        const host = String(msg.domain || '').trim().toLowerCase();
        if (!host) return { ok: false, error: 'missing domain' };
        const cfg = await getFilterConfig();
        const resolved = resolveEffectiveFilter(host, cfg);
        const key = resolved.matchedRuleKey || resolved.matchedPattern || host.replace(/^www\./, '');
        const existing = cfg.domains[key] ? { ...cfg.domains[key] } : { enabled: true };
        existing.autoDownload = Boolean(msg.enabled);
        cfg.domains[key] = existing;
        await api.storage.local.set({ filterConfig: cfg });
        if (existing.autoDownload && Number.isInteger(msg.tabId)) {
          void triggerAutoForTab(msg.tabId);
        }
        return { ok: true, key, autoDownload: existing.autoDownload };
      }

      case 'getJobs': {
        const res = await companionFetch('/jobs');
        if (res?.jobs) syncClaimedFromJobs(res.jobs);
        return { ok: true, ...res };
      }

      case 'pauseJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/pause`, { method: 'POST', body: '{}' });

      case 'resumeJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/resume`, { method: 'POST', body: '{}' });

      case 'stopJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/stop`, { method: 'POST', body: '{}' });

      case 'cancelJob': {
        const res = await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}/cancel`, { method: 'POST', body: '{}' });
        await releaseClaimedByJobId(msg.jobId);
        return res;
      }

      case 'deleteJob':
        return await companionFetch(`/jobs/${encodeURIComponent(msg.jobId)}`, { method: 'DELETE' });

      case 'getFilterConfig':
        return { ok: true, filterConfig: await getFilterConfig() };

      case 'saveFilterConfig': {
        await api.storage.local.set({ filterConfig: msg.filterConfig });
        try {
          const allTabs = await api.tabs.query({});
          await Promise.all(allTabs.map((t) => updateTabBadge(t.id)));
          for (const t of allTabs) {
            if (t?.url && /^https?:\/\//i.test(t.url)) {
              const bucket = tabStreams.get(t.id);
              if (bucket) {
                for (const normUrl of bucket.keys()) {
                  void maybeInspectCandidateInternals(t.id, normUrl);
                }
              }
              const eff = resolveEffectiveFilter(tabHost(t.url), msg.filterConfig);
              if (eff.autoDownload) void triggerAutoForTab(t.id);
            }
          }
        } catch {
          // ignore
        }
        return { ok: true };
      }

      case 'saveSettings': {
        const cur = await getSettings();
        const next = { ...cur, ...(msg.settings || {}) };
        await api.storage.local.set({ settings: next });
        return { ok: true, settings: next };
      }

      case 'exportBackup': {
        const [settings, filterConfig, compStatus] = await Promise.all([
          getSettings(),
          getFilterConfig(),
          companionFetch('/status', {}, false).catch(() => null),
        ]);
        const backup = exportBackupPayload({
          settings,
          filterConfig,
          companionSettings: compStatus?.settings || null,
        });
        return { ok: true, backup };
      }

      case 'importBackup': {
        const parsed = parseBackupPayload(msg.payload);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const mode = msg.mode === 'replace' ? 'replace' : 'merge';
        const [currentSettings, currentFilterConfig] = await Promise.all([
          getSettings(),
          getFilterConfig(),
        ]);
        const applied = applyBackup({
          currentSettings,
          currentFilterConfig,
          backup: parsed.backup,
          mode,
        });
        const nextSettings = {
          ...DEFAULT_SETTINGS,
          ...applied.settings,
          preferences: {
            ...DEFAULT_SETTINGS.preferences,
            ...(applied.settings?.preferences || {}),
          },
        };
        await api.storage.local.set({
          settings: nextSettings,
          filterConfig: applied.filterConfig,
        });
        let companionSynced = false;
        if (applied.companion && Object.keys(applied.companion).length > 0) {
          try {
            const payload = { ...applied.companion };
            if (mode === 'replace') {
              const curStatus = await companionFetch('/status', {}, false).catch(() => null);
              const existingHosts = Object.keys(curStatus?.settings?.hostLimits || {});
              const nextHosts = { ...(payload.hostLimits || {}) };
              for (const h of existingHosts) {
                if (!(h in nextHosts)) nextHosts[h] = null;
              }
              payload.hostLimits = nextHosts;
            }
            const cRes = await companionFetch('/settings', {
              method: 'POST',
              body: JSON.stringify(payload),
            }, false);
            companionSynced = Boolean(cRes?.ok);
          } catch {
            // companion offline: extension settings and filters are still restored
          }
        }
        try {
          const allTabs = await api.tabs.query({});
          await Promise.all(allTabs.map((t) => updateTabBadge(t.id)));
        } catch {
          // ignore
        }
        return {
          ok: true,
          mode,
          summary: parsed.summary,
          companionSynced,
          settings: nextSettings,
          filterConfig: applied.filterConfig,
        };
      }

      case 'getPlugins': {
        const settings = await getSettings();
        return {
          ok: true,
          plugins: sanitizeUserPlugins(settings.userPlugins),
          enableBuiltinJsonLd: settings.enableBuiltinJsonLd !== false,
          builtin: BUILTIN_JSONLD_PLUGIN_META,
          catalogPreferences: sanitizeCatalogPreferencesMap(settings.catalogPreferences),
        };
      }

      case 'saveCatalogPreferences': {
        const settings = await getSettings();
        const serviceId = String(msg.serviceId || '').trim();
        if (!serviceId) return { ok: false, error: 'Missing serviceId.' };
        const curMap = sanitizeCatalogPreferencesMap(settings.catalogPreferences);
        curMap[serviceId] = normalizeCatalogPreferences(msg.preferences);
        await api.storage.local.set({ settings: { ...settings, catalogPreferences: curMap } });
        return { ok: true, serviceId, preferences: curMap[serviceId], catalogPreferences: curMap };
      }

      case 'savePlugin': {
        const settings = await getSettings();
        const code = typeof msg.plugin?.code === 'string' ? msg.plugin.code.trim() : '';
        const meta = extractPluginMetadata(code);
        if (!meta.ok) return { ok: false, error: meta.error };
        const cur = sanitizeUserPlugins(settings.userPlugins);
        const incoming = sanitizeUserPlugins([{
          ...msg.plugin,
          id: msg.plugin?.id || meta.id,
          name: msg.plugin?.name || meta.name,
          version: msg.plugin?.version || meta.version,
          description: msg.plugin?.description ?? meta.description,
          matches: (Array.isArray(msg.plugin?.matches) && msg.plugin.matches.length > 0) ? msg.plugin.matches : meta.matches,
          code,
          updatedAt: new Date().toISOString(),
        }])[0];
        if (!incoming) return { ok: false, error: 'Plugin definition is invalid.' };
        const prevId = msg.previousId || incoming.id;
        const next = cur.filter((p) => p.id !== prevId && p.id !== incoming.id);
        next.unshift(incoming);
        await api.storage.local.set({ settings: { ...settings, userPlugins: next } });
        return { ok: true, plugin: incoming, plugins: next };
      }

      case 'deletePlugin': {
        const settings = await getSettings();
        const cur = sanitizeUserPlugins(settings.userPlugins);
        const next = cur.filter((p) => p.id !== msg.id);
        await api.storage.local.set({ settings: { ...settings, userPlugins: next } });
        return { ok: true, plugins: next };
      }

      case 'togglePlugin': {
        const settings = await getSettings();
        if (msg.id === BUILTIN_JSONLD_PLUGIN_META.id) {
          const nextFlag = msg.enabled !== undefined ? Boolean(msg.enabled) : !(settings.enableBuiltinJsonLd !== false);
          await api.storage.local.set({ settings: { ...settings, enableBuiltinJsonLd: nextFlag } });
          return { ok: true, enableBuiltinJsonLd: nextFlag };
        }
        const cur = sanitizeUserPlugins(settings.userPlugins);
        const next = cur.map((p) => (p.id === msg.id
          ? { ...p, enabled: msg.enabled !== undefined ? Boolean(msg.enabled) : !p.enabled }
          : p));
        await api.storage.local.set({ settings: { ...settings, userPlugins: next } });
        return { ok: true, plugins: next };
      }

      case 'getTabDocument': {
        const tab = await resolveTargetTab(msg.tabId);
        if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
          return { ok: false, error: 'Active tab is not an HTTP(S) page.' };
        }
        try {
          const res = await api.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => ({
              url: location.href,
              title: document.title || '',
              html: (document.documentElement?.outerHTML || '').slice(0, 32_000_000),
            }),
          });
          const doc = res?.[0]?.result;
          if (!doc) return { ok: false, error: 'Could not read document HTML from tab.' };
          return {
            ok: true,
            tabId: tab.id,
            url: doc.url || tab.url,
            title: doc.title || tab.title || '',
            html: doc.html || '',
            favIconUrl: tab.favIconUrl || '',
          };
        } catch (err) {
          return { ok: false, error: err?.message || 'Unable to inspect tab document.' };
        }
      }

      case 'pluginFetch': {
        let targetUrl;
        try {
          targetUrl = new URL(String(msg.url || ''));
        } catch {
          return { ok: false, error: 'Invalid URL' };
        }
        if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
          return { ok: false, error: 'Plugins may only fetch http:// and https:// URLs.' };
        }
        const opts = msg.options || {};
        const method = String(opts.method || 'GET').toUpperCase();
        if (!['GET', 'POST', 'HEAD'].includes(method)) {
          return { ok: false, error: `Unsupported method: ${method}` };
        }
        const reqHeaders = {};
        if (opts.headers && typeof opts.headers === 'object') {
          for (const [k, v] of Object.entries(opts.headers)) {
            if (typeof k === 'string' && typeof v === 'string') reqHeaders[k] = v;
          }
        }
        const effReferrer = (typeof opts.referrer === 'string' && opts.referrer)
          ? opts.referrer
          : (reqHeaders.Referer || reqHeaders.referer || '');
        const resp = await fetch(targetUrl.toString(), {
          method,
          headers: reqHeaders,
          body: method === 'POST' && typeof opts.body === 'string' ? opts.body : undefined,
          credentials: opts.credentials === 'omit' ? 'omit' : 'include',
          // Some engines drop a forbidden Referer header set via headers; the
          // standard referrer option applies the same value on both engines.
          ...(effReferrer
            ? { referrer: effReferrer, referrerPolicy: 'unsafe-url' }
            : {}),
        });
        const text = (await resp.text()).slice(0, 32_000_000);
        return {
          ok: resp.ok,
          status: resp.status,
          url: resp.url || targetUrl.toString(),
          contentType: resp.headers.get('content-type') || '',
          text,
        };
      }

      case 'queueCatalogItem': {
        const item = msg.item || {};
        const settings = await getSettings();
        const filterCfg = await getFilterConfig();

        // Page-mode items open in a background tab so StreamCatch's passive detector handles them
        if (!item.streamUrl || item.streamType === 'page') {
          const pUrl = item.pageUrl || item.streamUrl;
          if (!pUrl || !/^https?:\/\//i.test(pUrl)) {
            return { ok: false, error: 'Catalog item has neither a stream URL nor a valid page URL.' };
          }
          const createdTab = await api.tabs.create({ url: pUrl, active: false });
          return { ok: true, mode: 'tab', tabId: createdTab?.id };
        }

        const pageHost = item.pageHost || tabHost(item.pageUrl || item.streamUrl);
        const eff = resolveEffectiveFilter(pageHost, filterCfg);
        const headers = applyUserAgentPolicy(item.headers || {}, settings);
        let stType = item.streamType || 'progressive';
        let probed = null;
        if (stType === 'hls' || stType === 'dash') {
          try {
            probed = await companionFetch('/probe', {
              method: 'POST',
              body: JSON.stringify({ url: item.streamUrl, headers, useExtractor: false }),
            });
          } catch {
            probed = null;
          }
          if (probed?.drm) {
            return { ok: false, error: probed.drmReason || 'DRM-protected streams cannot be downloaded' };
          }
          if (probed?.streamType) stType = probed.streamType;
        }

        const prefs = {
          ...DEFAULT_PREFERENCES,
          ...(settings.preferences || {}),
          ...(Array.isArray(eff.preferredResolutions) && eff.preferredResolutions.length ? { preferredResolutions: eff.preferredResolutions } : {}),
          ...(Array.isArray(eff.preferredAudioLanguages) && eff.preferredAudioLanguages.length ? { preferredAudioLanguages: eff.preferredAudioLanguages } : {}),
          ...(item.language ? { preferredAudioLanguages: [item.language, ...(settings.preferences?.preferredAudioLanguages || [])] } : {}),
        };
        const variants = probed?.variants || [];
        const bestVar = variants.length > 0 ? pickPreferredVariant(variants, prefs) : null;
        const pickedAudio = (item.audioTracks?.length ? item.audioTracks : null)
          || pickPreferredTracks(probed?.audioTracks || [], prefs.preferredAudioLanguages, { selectAllMatching: true });
        const pickedSubs = (item.subtitleTracks?.length ? item.subtitleTracks : null)
          || pickPreferredTracks(probed?.subtitleTracks || [], prefs.preferredSubtitleLanguages, { selectAllMatching: true });

        const container = item.container || settings.defaultContainer || 'mkv';
        const epMeta = item.episodeMeta || {};
        const fallbackName = item.filename || deriveFilename({
          tabTitle: epMeta.show && epMeta.season != null && epMeta.episode != null
            ? `${epMeta.show} - S${String(epMeta.season).padStart(2, '0')}E${String(epMeta.episode).padStart(2, '0')}`
            : (epMeta.title || 'stream'),
          streamUrl: item.streamUrl,
          container,
          cleanTitle: settings.cleanTitle !== false,
          domain: pageHost,
          template: eff.filenameTemplate || settings.filenameTemplate,
        });

        const { activePreset: preset, templateSpec } = buildTemplateSpec({
          effective: eff,
          settings,
          prefs,
          domain: pageHost,
          overrideAudioLangs: item.language ? [item.language] : null,
        });
        const baseMeta = {
          kind: epMeta.season != null && epMeta.episode != null ? 'show' : (epMeta.kind === 'movie' ? 'movie' : 'show'),
          name: epMeta.title || fallbackName,
          showname: epMeta.show || epMeta.title || fallbackName,
          year: epMeta.year || undefined,
          season: epMeta.season,
          episode: epMeta.episode,
          episodename: epMeta.episodeTitle || '',
          posterUrl: epMeta.posterUrl || '',
        };
        const streamPlan = resolveStreamMetadataPlan({
          resolvedMeta: baseMeta,
          preset,
          domainRule: item.language ? { ...eff, defaultAudioLanguages: [item.language] } : eff,
          settings,
          audioTracks: pickedAudio,
          subtitleTracks: pickedSubs,
          domain: pageHost,
          container,
          fallbackFilename: fallbackName,
        });

        const refHost = tabHost(headers.Referer || headers.Origin || '');
        const job = {
          sourceUrl: item.streamUrl,
          container,
          filename: streamPlan.filename || fallbackName,
          connections: settings.connections ?? 'auto',
          headers,
          ...(item.faviconUrl ? { faviconUrl: item.faviconUrl } : {}),
          ...(pageHost ? { pageHost } : {}),
          ...(refHost ? { hosterHost: refHost } : {}),
          video: {
            url: bestVar?.url || item.streamUrl,
            type: bestVar?.type || stType,
            initUrl: bestVar?.initUrl,
            segments: bestVar?.segments,
            drm: false,
          },
          audio: streamPlan.audioTracks,
          subtitles: streamPlan.subtitleTracks,
          ...(streamPlan.videoLanguage ? { videoLanguage: streamPlan.videoLanguage } : {}),
          ...(streamPlan.videoAudioLanguage ? { videoAudioLanguage: streamPlan.videoAudioLanguage } : {}),
          ...(streamPlan.videoAudioTitle ? { videoAudioTitle: streamPlan.videoAudioTitle } : {}),
          templateSpec,
          metadata: {
            stripExisting: settings.stripMetadata !== false,
            title: streamPlan.containerTitle || streamPlan.filename || fallbackName,
            videoTitle: streamPlan.videoTitle || '',
            sourceUrl: item.pageUrl || item.streamUrl,
            embedSourceUrl: settings.embedSourceUrl !== false,
            comment: settings.defaultMetadataComment || '',
          },
          ...(settings.enableMetadataLookup !== false ? {
            metadataQuery: {
              title: epMeta.show && epMeta.season != null && epMeta.episode != null
                ? `${epMeta.show} S${String(epMeta.season).padStart(2, '0')}E${String(epMeta.episode).padStart(2, '0')}${epMeta.episodeTitle ? ` ${epMeta.episodeTitle}` : ''}`
                : (epMeta.title || fallbackName),
              pageUrl: item.pageUrl || '',
              online: true,
            },
          } : {}),
        };
        const check = validateDownloadJob(job);
        if (!check.valid) return { ok: false, error: check.error };
        const res = await companionFetch('/jobs', {
          method: 'POST',
          body: JSON.stringify(job),
        });
        if (res?.job) {
          lastKnownJobs = [res.job, ...lastKnownJobs.filter((j) => j?.id !== res.job.id)];
        }
        return { ok: true, mode: 'companion', ...res };
      }

      case 'openManager': {
        const qs = new URLSearchParams();
        if (msg.tabId) qs.set('tabId', String(msg.tabId));
        if (msg.view) qs.set('view', msg.view);
        if (msg.streamUrl) qs.set('stream', msg.streamUrl);
        if (msg.domain) qs.set('domain', msg.domain);
        if (msg.draft) qs.set('draft', typeof msg.draft === 'string' ? msg.draft : JSON.stringify(msg.draft));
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
