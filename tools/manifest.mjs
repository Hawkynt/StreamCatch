// Extension manifest per target browser (spec §10).

export const GECKO_ID = 'streamcatch@hawkynt.github.io';

export function manifest(target, version) {
  if (!/^\d+(\.\d+){0,3}$/.test(version) || version.split('.').some((p) => Number(p) > 65535 || (p.length > 1 && p.startsWith('0')))) {
    throw new Error(`invalid extension version ${version}`);
  }
  if (target !== 'chromium' && target !== 'firefox') throw new Error(`unknown target ${target}`);
  const m = {
    manifest_version: 3,
    name: 'StreamCatch',
    short_name: 'StreamCatch',
    version,
    description: 'Detect media streams, filter noise per domain, pick video/audio/subtitle tracks, and mux directly to MKV or MP4.',
    icons: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' },
    action: {
      default_title: 'StreamCatch',
      default_popup: 'src/ui/popup.html',
      default_icon: { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' },
    },
    permissions: ['webRequest', 'tabs', 'scripting', 'storage', 'downloads', 'alarms', 'nativeMessaging'],
    host_permissions: ['<all_urls>'],
  };
  if (target === 'chromium') {
    m.background = { service_worker: 'src/background/main.js', type: 'module' };
    m.minimum_chrome_version = '116';
    m.sandbox = { pages: ['src/ui/plugin-sandbox.html'] };
    m.content_security_policy = {
      sandbox: "sandbox allow-scripts; script-src 'self' 'unsafe-eval'",
    };
  } else {
    m.background = { scripts: ['src/background/main.js'], type: 'module' };
    m.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: '128.0',
        data_collection_permissions: { required: ['none'] },
      },
    };
  }
  return m;
}
