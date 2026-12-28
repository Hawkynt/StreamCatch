// Read-only MAIN-world fetch/XHR manifest signature sniffer (spec §3).
// Detects extensionless or disguised-MIME #EXTM3U and <MPD manifests across all frames without
// modifying responses, touching credentials, or circumventing DRM.
(() => {
  if (globalThis.__streamcatchSnifferInstalled) return;
  globalThis.__streamcatchSnifferInstalled = true;

  const MAX_BYTES = 2 * 1024 * 1024;

  function maybePost(url, text) {
    if (!url || !text || text.length > MAX_BYTES) return;
    const head = text.slice(0, 512).trimStart();
    if (head.startsWith('#EXTM3U') || head.includes('<MPD') || head.includes('<mpd')) {
      try {
        window.postMessage({ __streamcatch_manifest__: true, url: String(url), text }, '*');
      } catch {
        // ignore postMessage errors
      }
    }
  }

  if (typeof globalThis.fetch === 'function') {
    const origFetch = globalThis.fetch;
    globalThis.fetch = function streamcatchFetch(...args) {
      const p = origFetch.apply(this, args);
      p.then((resp) => {
        if (!resp || !resp.ok || typeof resp.clone !== 'function') return;
        const ct = (resp.headers?.get('content-type') || '').toLowerCase();
        if (ct.startsWith('video/') || ct.startsWith('audio/') || ct.startsWith('font/')) return;
        const len = parseInt(resp.headers?.get('content-length') || '0', 10);
        if (len > MAX_BYTES) return;
        const finalUrl = resp.url || (typeof args[0] === 'string' ? args[0] : args[0]?.url) || '';
        resp.clone().text().then((txt) => maybePost(finalUrl, txt)).catch(() => {});
      }).catch(() => {});
      return p;
    };
  }

  if (typeof globalThis.XMLHttpRequest === 'function') {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function streamcatchOpen(method, url, ...rest) {
      this.__scUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function streamcatchSend(...args) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType !== '' && this.responseType !== 'text') return;
          const url = this.responseURL || this.__scUrl || '';
          maybePost(url, this.responseText || '');
        } catch {
          // ignore
        }
      });
      return origSend.apply(this, args);
    };
  }
})();
