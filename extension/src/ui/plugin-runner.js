// Parent-side RPC client for executing user plugins inside plugin-sandbox.html
// and built-in providers (Schema.org JSON-LD, SerienStream, Anime-Loads; spec §12).
import {
  BUILTIN_JSONLD_PLUGIN_META,
  BUILTIN_SERIENSTREAM_PLUGIN_META,
  BUILTIN_ANIMELOADS_PLUGIN_META,
  discoverJsonLdCatalog,
  normalizeCatalog,
  normalizeResolveResult,
} from '../domain/plugins.js';
import { discoverSerienstreamCatalog, resolveSerienstreamEpisode } from '../domain/serienstream.js';
import { discoverAnimeLoadsCatalog, resolveAnimeLoadsEpisode } from '../domain/animeloads.js';

const CHANNEL = 'streamcatch-plugin-v1';

// Built-in site providers run directly in the UI context with an RPC-backed fetch ctx.
const BUILTIN_DRIVERS = new Map([
  [BUILTIN_SERIENSTREAM_PLUGIN_META.id, { discover: discoverSerienstreamCatalog, resolve: resolveSerienstreamEpisode }],
  [BUILTIN_ANIMELOADS_PLUGIN_META.id, { discover: discoverAnimeLoadsCatalog, resolve: resolveAnimeLoadsEpisode }],
]);

// True for built-ins that ship a site scraper driver (everything except JSON-LD).
export function isBuiltinSitePlugin(plugin) {
  return Boolean(plugin?.builtin && BUILTIN_DRIVERS.has(plugin?.id));
}

function buildBuiltinCtx({ url = '', html = '', title = '' } = {}, fetchRpc = null) {
  const rpc = async (u, opts) => {
    if (typeof fetchRpc !== 'function') throw new Error('Network fetch RPC unavailable in preview mode.');
    const res = await fetchRpc(u, opts || {});
    return {
      ok: Boolean(res?.ok),
      status: Number(res?.status) || 0,
      url: String(res?.url || u),
      text: typeof res?.text === 'string' ? res.text : '',
      contentType: String(res?.contentType || ''),
      error: String(res?.error || ''),
    };
  };
  return {
    url,
    html,
    title,
    parseHtml(htmlStr) {
      return new DOMParser().parseFromString(String(htmlStr ?? ''), 'text/html');
    },
    resolveUrl(rel, base) {
      try {
        return new URL(String(rel || ''), String(base || url)).toString();
      } catch {
        return '';
      }
    },
    async fetchText(u, opts) {
      return rpc(u, opts);
    },
    async fetchJson(u, opts) {
      const res = await rpc(u, opts);
      if (!res.ok) return res;
      try {
        return { ...res, json: JSON.parse(res.text || 'null') };
      } catch {
        return { ...res, json: null, error: 'invalid json' };
      }
    },
    log() {},
  };
}

let sandboxIframe = null;
let sandboxReadyPromise = null;
let nextRunId = 1;
const pendingRuns = new Map();

function ensureSandboxFrame(fetchRpc) {
  if (sandboxReadyPromise && sandboxIframe?.isConnected) {
    sandboxIframe._fetchRpc = fetchRpc;
    return sandboxReadyPromise;
  }

  sandboxReadyPromise = new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.src = 'plugin-sandbox.html';
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe._fetchRpc = fetchRpc;

    const readyTimer = setTimeout(() => {
      reject(new Error('Plugin sandbox did not initialize in time.'));
    }, 8000);

    const onMessage = async (ev) => {
      const msg = ev.data;
      if (!msg || msg.channel !== CHANNEL || ev.source !== iframe.contentWindow) return;

      if (msg.kind === 'sandbox-ready') {
        clearTimeout(readyTimer);
        resolve(iframe);
        return;
      }

      if (msg.kind === 'rpc-fetch') {
        const rpc = iframe._fetchRpc;
        try {
          if (typeof rpc !== 'function') throw new Error('Network fetch RPC unavailable in preview mode.');
          const res = await rpc(msg.url, msg.options || {});
          if (!res?.ok) throw new Error(res?.error || `HTTP ${res?.status || 'error'}`);
          const payload = msg.responseKind === 'json'
            ? { ok: true, status: res.status, url: res.url, json: JSON.parse(res.text || 'null') }
            : { ok: true, status: res.status, url: res.url, text: res.text || '' };
          iframe.contentWindow.postMessage({
            channel: CHANNEL,
            kind: 'rpc-fetch-result',
            fetchId: msg.fetchId,
            ok: true,
            result: payload,
          }, '*');
        } catch (err) {
          iframe.contentWindow.postMessage({
            channel: CHANNEL,
            kind: 'rpc-fetch-result',
            fetchId: msg.fetchId,
            ok: false,
            error: err?.message || String(err),
          }, '*');
        }
        return;
      }

      if (msg.kind === 'run-result') {
        const pending = pendingRuns.get(msg.runId);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingRuns.delete(msg.runId);
        pending.resolve(msg);
      }
    };

    window.addEventListener('message', onMessage);
    document.body.appendChild(iframe);
    sandboxIframe = iframe;
  });

  return sandboxReadyPromise;
}

async function callSandbox(payload, { fetchRpc = null, timeoutMs = 25000 } = {}) {
  const iframe = await ensureSandboxFrame(fetchRpc);
  iframe._fetchRpc = fetchRpc;
  const runId = `run_${nextRunId++}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRuns.delete(runId);
      reject(new Error(`Plugin execution timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    pendingRuns.set(runId, { resolve, reject, timer });
    iframe.contentWindow.postMessage({ channel: CHANNEL, runId, ...payload }, '*');
  });
}

export async function validatePluginInSandbox(code) {
  try {
    const res = await callSandbox({ op: 'validate', code }, { timeoutMs: 6000 });
    return res;
  } catch (err) {
    return { ok: false, error: err?.message || String(err), logs: [] };
  }
}

export async function runPluginDiscover(plugin, { url = '', html = '', title = '' } = {}, fetchRpc = null) {
  if (!plugin) return { ok: false, error: 'No plugin selected.', logs: [] };
  if (plugin.id === BUILTIN_JSONLD_PLUGIN_META.id || plugin.builtin) {
    const driver = BUILTIN_DRIVERS.get(plugin.id);
    if (driver) {
      try {
        const catalog = normalizeCatalog(
          await driver.discover(html, buildBuiltinCtx({ url, html, title }, fetchRpc)),
          { fallbackTitle: title, baseUrl: url },
        );
        return { ok: true, catalog, logs: [] };
      } catch (err) {
        return { ok: false, error: err?.message || String(err), logs: [] };
      }
    }
    const catalog = discoverJsonLdCatalog(html, { url, title });
    return { ok: true, catalog, logs: [] };
  }
  const res = await callSandbox(
    { op: 'discover', code: plugin.code, ctx: { url, html, title } },
    { fetchRpc, timeoutMs: 25000 },
  );
  if (!res.ok) return { ok: false, error: res.error || 'Plugin discover() failed.', logs: res.logs || [] };
  const catalog = normalizeCatalog(res.result, { fallbackTitle: title, baseUrl: url });
  return { ok: true, catalog, logs: res.logs || [] };
}

export async function runPluginResolve(plugin, episode, selection, { url = '', title = '' } = {}, fetchRpc = null) {
  if (!plugin) return { ok: false, error: 'No plugin selected.', logs: [] };
  if (plugin.id === BUILTIN_JSONLD_PLUGIN_META.id || plugin.builtin) {
    const driver = BUILTIN_DRIVERS.get(plugin.id);
    if (driver?.resolve) {
      try {
        const raw = await driver.resolve(episode, selection, buildBuiltinCtx(
          { url: String(episode?.url || url), html: '', title },
          fetchRpc,
        ));
        const resolved = normalizeResolveResult(raw, episode, selection, { baseUrl: url || String(episode?.url || '') });
        return { ok: true, resolved, logs: [] };
      } catch (err) {
        return { ok: false, error: err?.message || String(err), logs: [] };
      }
    }
    const resolved = normalizeResolveResult(null, episode, selection, { baseUrl: url });
    return { ok: true, resolved, logs: [] };
  }
  const res = await callSandbox(
    { op: 'resolve', code: plugin.code, episode, selection, ctx: { url, html: '', title } },
    { fetchRpc, timeoutMs: 25000 },
  );
  if (!res.ok) return { ok: false, error: res.error || 'Plugin resolve() failed.', logs: res.logs || [] };
  const resolved = normalizeResolveResult(res.result, episode, selection, { baseUrl: url });
  return { ok: true, resolved, logs: res.logs || [] };
}
