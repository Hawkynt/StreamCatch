// ISOLATED-world relay forwarding read-only sniffed manifest texts to the background worker.
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.sendMessage) return;

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__streamcatch_manifest__ !== true) return;
    if (typeof data.url !== 'string' || typeof data.text !== 'string') return;
    try {
      api.runtime.sendMessage({
        type: 'sniffedManifest',
        url: data.url,
        text: data.text,
        frameUrl: location.href,
      }).catch?.(() => {});
    } catch {
      // extension reloaded or disconnected
    }
  });
})();
