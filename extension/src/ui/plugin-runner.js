// Parent-side RPC client for executing user plugins inside plugin-sandbox.html
// and built-in Schema.org JSON-LD discovery (spec §12).
import {
  BUILTIN_JSONLD_PLUGIN_META,
  discoverJsonLdCatalog,
  normalizeCatalog,
  normalizeResolveResult,
} from '../domain/plugins.js';

const CHANNEL = 'streamcatch-plugin-v1';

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
  if (!plugin || plugin.id === BUILTIN_JSONLD_PLUGIN_META.id || plugin.builtin) {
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
