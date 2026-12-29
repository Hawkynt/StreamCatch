// Isolated null-origin sandbox runtime for user-supplied StreamCatch site plugins (spec §12.2).
// Runs inside an MV3 sandboxed iframe with zero access to browser/chrome extension APIs.
(function () {
  'use strict';

  const CHANNEL = 'streamcatch-plugin-v1';
  const pendingFetches = new Map();
  let nextFetchId = 1;

  function compilePluginModule(sourceCode) {
    const raw = String(sourceCode || '').trim();
    if (!raw) throw new Error('Plugin source code is empty.');

    // Support: `export default { ... }`, `module.exports = ...`, or bare function `discover(ctx)`.
    const rewritten = raw
      .replace(/^\s*export\s+default\s+/m, 'module.exports = ')
      .replace(/^\s*export\s+(?:async\s+)?function\s+(discover|resolve)\b/gm, (_, fn) => `async function ${fn}`);

    const factory = new Function(
      'module',
      'exports',
      `"use strict";\n${rewritten}\n;if (!module.exports || (typeof module.exports === 'object' && Object.keys(module.exports).length === 0)) {\n  const auto = {};\n  if (typeof discover === 'function') auto.discover = discover;\n  if (typeof resolve === 'function') auto.resolve = resolve;\n  if (Object.keys(auto).length > 0) module.exports = auto;\n}\nreturn module.exports;`,
    );
    const mod = { exports: {} };
    const result = factory(mod, mod.exports);
    const pluginObj = (result && typeof result === 'object') ? result : mod.exports;
    if (!pluginObj || typeof pluginObj.discover !== 'function') {
      throw new Error('Plugin must export an object with a discover(ctx) function.');
    }
    return pluginObj;
  }

  function buildContext(parentWin, runId, meta, logs) {
    const baseUrl = String(meta?.url || '');

    const rpcFetch = (kind, url, opts) => new Promise((resolve, reject) => {
      const fetchId = `${runId}_f_${nextFetchId++}`;
      const timer = setTimeout(() => {
        pendingFetches.delete(fetchId);
        reject(new Error(`Plugin fetch timed out: ${url}`));
      }, Math.min(20000, Math.max(2000, Number(opts?.timeoutMs) || 15000)));
      pendingFetches.set(fetchId, { resolve, reject, timer });
      parentWin.postMessage({
        channel: CHANNEL,
        kind: 'rpc-fetch',
        runId,
        fetchId,
        responseKind: kind,
        url: String(url || ''),
        options: opts && typeof opts === 'object' ? {
          method: opts.method || 'GET',
          headers: opts.headers || {},
          body: typeof opts.body === 'string' ? opts.body : undefined,
          credentials: opts.credentials === 'omit' ? 'omit' : 'include',
          ...(typeof opts.referrer === 'string' && opts.referrer ? { referrer: opts.referrer } : {}),
        } : {},
      }, '*');
    });

    return {
      url: baseUrl,
      html: String(meta?.html || ''),
      title: String(meta?.title || ''),
      parseHtml(htmlStr) {
        return new DOMParser().parseFromString(String(htmlStr ?? ''), 'text/html');
      },
      resolveUrl(rel, base) {
        try {
          return new URL(String(rel || ''), String(base || baseUrl)).toString();
        } catch {
          return '';
        }
      },
      async fetchText(url, opts) {
        const res = await rpcFetch('text', url, opts);
        return res;
      },
      async fetchJson(url, opts) {
        const res = await rpcFetch('json', url, opts);
        return res;
      },
      log(...args) {
        const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
        if (logs.length < 50) logs.push(line.slice(0, 400));
      },
    };
  }

  window.addEventListener('message', async (ev) => {
    const msg = ev.data;
    if (!msg || msg.channel !== CHANNEL) return;

    if (msg.kind === 'rpc-fetch-result') {
      const pending = pendingFetches.get(msg.fetchId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingFetches.delete(msg.fetchId);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || 'Fetch failed'));
      return;
    }

    const parentWin = ev.source;
    const runId = msg.runId;
    const logs = [];
    const reply = (payload) => {
      try {
        parentWin.postMessage({ channel: CHANNEL, kind: 'run-result', runId, logs, ...payload }, '*');
      } catch (err) {
        parentWin.postMessage({ channel: CHANNEL, kind: 'run-result', runId, logs, ok: false, error: err?.message || String(err) }, '*');
      }
    };

    try {
      if (msg.op === 'validate') {
        const mod = compilePluginModule(msg.code);
        reply({
          ok: true,
          result: {
            id: mod.id || '',
            name: mod.name || '',
            version: mod.version || '1.0.0',
            description: mod.description || '',
            matches: Array.isArray(mod.matches) ? mod.matches.map(String) : [],
            hasDiscover: typeof mod.discover === 'function',
            hasResolve: typeof mod.resolve === 'function',
          },
        });
        return;
      }

      if (msg.op === 'discover') {
        const mod = compilePluginModule(msg.code);
        const ctx = buildContext(parentWin, runId, msg.ctx, logs);
        const out = await mod.discover(ctx);
        reply({ ok: true, result: out });
        return;
      }

      if (msg.op === 'resolve') {
        const mod = compilePluginModule(msg.code);
        if (typeof mod.resolve !== 'function') {
          reply({ ok: true, result: null });
          return;
        }
        const ctx = buildContext(parentWin, runId, msg.ctx, logs);
        const out = await mod.resolve(msg.episode, msg.selection, ctx);
        reply({ ok: true, result: out });
        return;
      }

      reply({ ok: false, error: `Unknown plugin sandbox op: ${msg.op}` });
    } catch (err) {
      reply({ ok: false, error: err?.message || String(err) });
    }
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ channel: CHANNEL, kind: 'sandbox-ready' }, '*');
  }
})();
