import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateDownloadJob,
  COMPANION_HEADER,
  DEFAULT_PORT,
  CONTAINERS,
  EXPECTED_COMPANION_VERSION,
  EXPECTED_PROTOCOL_VERSION,
  compareSemver,
  evaluateCompanionStatus,
  detectShellProfile,
  buildCompanionCommands,
  buildComponentInstallCommands,
  resolveEffectiveUserAgent,
  formatConcurrencyBadge,
  resolveHosterFavicon,
} from '../extension/src/domain/protocol.js';

test('protocol constants match specification', () => {
  assert.equal(COMPANION_HEADER, 'X-StreamCatch');
  assert.equal(DEFAULT_PORT, 8770);
  for (const c of ['mkv', 'mp4', 'webm', 'mov', 'avi', 'ts', 'flv']) {
    assert.ok(CONTAINERS.includes(c), `missing container ${c}`);
  }
});

test('validateDownloadJob accepts valid multi-audio/multi-subtitle MKV and MP4 jobs', () => {
  const ok = validateDownloadJob({
    container: 'mkv',
    filename: 'Alpine Documentary',
    video: { url: 'https://cdn1.example/v1080.m3u8', type: 'hls' },
    audio: [
      { url: 'https://cdn2.example/en.m3u8', type: 'hls', language: 'en', title: 'English' },
      { url: 'https://cdn2.example/de.m3u8', type: 'hls', language: 'de', title: 'Deutsch' },
    ],
    subtitles: [
      { url: 'https://cdn3.example/en.vtt', format: 'vtt', language: 'en', title: 'English' },
    ],
    connections: 8,
  });
  assert.equal(ok.valid, true);
});

test('validateDownloadJob refuses DRM streams, empty track selections, invalid containers and path traversal', () => {
  const drm = validateDownloadJob({
    container: 'mkv',
    filename: 'Protected',
    drm: true,
    video: { url: 'https://cdn.example/drm.mpd', type: 'dash', drm: true },
  });
  assert.equal(drm.valid, false);
  assert.match(drm.error, /DRM/i);

  const empty = validateDownloadJob({ container: 'mp4', filename: 'Empty' });
  assert.equal(empty.valid, false);
  assert.match(empty.error, /track/i);

  const badContainer = validateDownloadJob({
    container: 'exe',
    filename: 'Test',
    video: { url: 'https://cdn.example/v.mp4', type: 'progressive' },
  });
  assert.equal(badContainer.valid, false);
  assert.match(badContainer.error, /container/i);

  // Expanded containers (avi, mov, webm, ts, flv) and metadata/thumbnail payloads are accepted
  for (const container of ['avi', 'mov', 'webm', 'ts', 'flv']) {
    const ok = validateDownloadJob({
      container,
      filename: 'Sample',
      video: { url: 'https://cdn.example/v.mp4', type: 'progressive' },
      videoLanguage: 'deu',
      metadata: { stripExisting: true, title: 'Sample', videoTitle: '', sourceUrl: 'https://site.example/watch/1', embedSourceUrl: true },
      thumbnail: { mode: 'generate', timestampSeconds: 3, embed: true, saveSidecar: false },
    });
    assert.equal(ok.valid, true, `container ${container} should be valid`);
  }

  const traversal = validateDownloadJob({
    container: 'mkv',
    filename: '../../etc/passwd',
    video: { url: 'https://cdn.example/v.mp4', type: 'progressive' },
  });
  assert.equal(traversal.valid, false);
  assert.match(traversal.error, /filename/i);
});

test('compareSemver and evaluateCompanionStatus detect offline, outdated and up-to-date companions', () => {
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.equal(compareSemver('0.0.9', '0.1.0'), -1);
  assert.equal(compareSemver('0.2.0', '0.1.0'), 1);
  assert.equal(compareSemver('0.1.0+42', '0.1.0'), 0);

  const offline = evaluateCompanionStatus({ ok: false, error: 'ECONNREFUSED' });
  assert.equal(offline.state, 'offline');
  assert.equal(offline.outdated, false);

  // Older companion missing protocolVersion (defaults to 1 < expected 2) is flagged outdated
  const oldProto = evaluateCompanionStatus({ ok: true, version: '0.1.0', ffmpeg: true });
  assert.equal(oldProto.state, 'outdated');
  assert.equal(oldProto.outdated, true);
  assert.equal(oldProto.runningProtocol, 1);
  assert.equal(oldProto.expectedProtocol, EXPECTED_PROTOCOL_VERSION);

  // Lower semver is also flagged outdated even if protocolVersion matches
  const oldVer = evaluateCompanionStatus({
    ok: true,
    version: '0.0.8',
    protocolVersion: EXPECTED_PROTOCOL_VERSION,
  });
  assert.equal(oldVer.state, 'outdated');
  assert.equal(oldVer.outdated, true);

  // Matching version + protocolVersion is healthy
  const current = evaluateCompanionStatus({
    ok: true,
    version: EXPECTED_COMPANION_VERSION,
    protocolVersion: EXPECTED_PROTOCOL_VERSION,
    ffmpeg: true,
  });
  assert.equal(current.state, 'ok');
  assert.equal(current.outdated, false);
});

test('detectShellProfile and buildCompanionCommands generate valid sh, pwsh and cmd start/restart commands', () => {
  assert.equal(detectShellProfile('linux'), 'sh');
  assert.equal(detectShellProfile('Darwin'), 'sh');
  assert.equal(detectShellProfile('Windows NT 10.0'), 'pwsh');

  const shStart = buildCompanionCommands({ action: 'start', shell: 'sh', port: 8770, scriptPath: '/opt/my path/streamcatch.py' });
  assert.match(shStart.command, /python3 '\/opt\/my path\/streamcatch\.py' serve --port 8770/);
  assert.match(shStart.instruction, /paste.*start the companion/i);

  const shRestart = buildCompanionCommands({ action: 'restart', shell: 'sh', port: 8771, scriptPath: '/opt/streamcatch.py' });
  assert.match(shRestart.command, /pkill/);
  assert.match(shRestart.command, /--port 8771/);
  assert.match(shRestart.instruction, /restart the companion/i);

  const pwshRestart = buildCompanionCommands({ action: 'restart', shell: 'pwsh', port: 8770, scriptPath: 'C:\\Tools\\streamcatch.py' });
  assert.match(pwshRestart.command, /Stop-Process/);
  assert.match(pwshRestart.command, /Start-Process/);
  assert.match(pwshRestart.command, /8770/);
  assert.match(pwshRestart.instruction, /PowerShell/i);

  const cmdStart = buildCompanionCommands({ action: 'start', shell: 'cmd', port: 8770, scriptPath: 'C:\\Tools\\streamcatch.py' });
  assert.match(cmdStart.command, /python "C:\\Tools\\streamcatch\.py" serve --port 8770/);
  assert.match(cmdStart.instruction, /Command Prompt/i);

  const cmdRestart = buildCompanionCommands({ action: 'restart', shell: 'cmd', port: 8770 });
  assert.match(cmdRestart.command, /start "" \/b python/);
});

test('buildComponentInstallCommands generates copyable install commands for ffmpeg and yt-dlp across shells', () => {
  const ffLinux = buildComponentInstallCommands({ component: 'ffmpeg', shell: 'sh', platform: 'linux' });
  assert.match(ffLinux.command, /ffmpeg/i);
  assert.match(ffLinux.instruction, /install ffmpeg/i);

  const ffMac = buildComponentInstallCommands({ component: 'ffmpeg', shell: 'sh', platform: 'darwin' });
  assert.match(ffMac.command, /brew install ffmpeg/i);

  const ffWin = buildComponentInstallCommands({ component: 'ffmpeg', shell: 'pwsh', platform: 'windows' });
  assert.match(ffWin.command, /winget install/i);
  assert.match(ffWin.command, /FFmpeg/i);

  const ytSh = buildComponentInstallCommands({ component: 'yt-dlp', shell: 'sh', platform: 'linux' });
  assert.match(ytSh.command, /yt-dlp/i);

  const ytCmd = buildComponentInstallCommands({ component: 'yt-dlp', shell: 'cmd', platform: 'windows' });
  assert.match(ytCmd.command, /winget install/i);
  assert.match(ytCmd.command, /yt-dlp/i);
});

test('validateDownloadJob accepts auto and 1..128 connections, and concurrency badge highlights auto-derived limits', () => {
  const autoJob = validateDownloadJob({
    container: 'mkv',
    filename: 'Adaptive Sample',
    connections: 'auto',
    video: { url: 'https://cdn.example/master.m3u8', type: 'hls' },
  });
  assert.equal(autoJob.valid, true);

  const highJob = validateDownloadJob({
    container: 'mkv',
    filename: 'High Conn Sample',
    connections: 100,
    video: { url: 'https://cdn.example/master.m3u8', type: 'hls' },
  });
  assert.equal(highJob.valid, true);

  const tooHigh = validateDownloadJob({
    container: 'mkv',
    filename: 'Too High',
    connections: 200,
    video: { url: 'https://cdn.example/master.m3u8', type: 'hls' },
  });
  assert.equal(tooHigh.valid, false);

  const autoBadge = formatConcurrencyBadge({
    requested: 100,
    effective: 3,
    autoAdjusted: true,
    reason: 'Host cdn.example rejected >3 concurrent connections (HTTP 429)',
  });
  assert.equal(autoBadge.isAutoDerived, true);
  assert.match(autoBadge.text, /3/);
  assert.match(autoBadge.tooltip, /100/);
  assert.match(autoBadge.tooltip, /429/);

  const manualBadge = formatConcurrencyBadge({
    requested: 8,
    effective: 8,
    autoAdjusted: false,
    reason: null,
  });
  assert.equal(manualBadge.isAutoDerived, false);
});

test('resolveEffectiveUserAgent supports browser cloning, request passthrough, companion default and custom UA', () => {
  const browserUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Vivaldi/7.0';
  const reqUA = 'Mozilla/5.0 RequestHeaderUA';

  assert.equal(
    resolveEffectiveUserAgent({ mode: 'browser', browserUserAgent: browserUA, requestUserAgent: reqUA }),
    browserUA,
  );
  assert.equal(
    resolveEffectiveUserAgent({ mode: 'request', browserUserAgent: browserUA, requestUserAgent: reqUA }),
    reqUA,
  );
  assert.equal(
    resolveEffectiveUserAgent({ mode: 'companion', browserUserAgent: browserUA, requestUserAgent: reqUA }),
    null,
  );
  assert.equal(
    resolveEffectiveUserAgent({ mode: 'custom', browserUserAgent: browserUA, customUserAgent: 'CustomAgent/2.0' }),
    'CustomAgent/2.0',
  );
});

test('resolveHosterFavicon picks embedded hoster favicon or tab favicon with clean CDN tooltip and fallback', () => {
  // Direct hoster tab: uses captured browser favIconUrl first, falls back to /favicon.ico
  const direct = resolveHosterFavicon({
    host: 'edge-cdn.media-net.example',
    pageHost: 'hoster.example',
    faviconUrl: 'https://hoster.example/assets/icon.png',
    metadata: { sourceUrl: 'https://hoster.example/v/abc123' },
  });
  assert.equal(direct.host, 'hoster.example');
  assert.equal(direct.primaryUrl, 'https://hoster.example/assets/icon.png');
  assert.equal(direct.fallbackUrl, 'https://hoster.example/favicon.ico');
  assert.equal(direct.monogram, 'H');
  assert.match(direct.tooltip, /hoster\.example/i);
  assert.match(direct.tooltip, /edge-cdn\.media-net\.example/i);

  // Embedded iframe hoster: prefers actual iframe hoster's favicon over parent page favicon
  const iframe = resolveHosterFavicon({
    host: 'cdn1.stream.example',
    hosterHost: 'embed-player.example',
    pageHost: 'catalog.example',
    faviconUrl: 'https://catalog.example/favicon.ico',
    metadata: { sourceUrl: 'https://catalog.example/watch/ep1' },
  });
  assert.equal(iframe.host, 'embed-player.example');
  assert.equal(iframe.primaryUrl, 'https://embed-player.example/favicon.ico');
  assert.equal(iframe.fallbackUrl, 'https://catalog.example/favicon.ico');
  assert.equal(iframe.monogram, 'E');

  // Legacy job without faviconUrl/pageHost still derives host from metadata.sourceUrl
  const legacy = resolveHosterFavicon({
    host: 'cdn.example',
    metadata: { sourceUrl: 'https://www.videos.example.org/watch/1' },
  });
  assert.equal(legacy.host, 'videos.example.org');
  assert.equal(legacy.primaryUrl, 'https://videos.example.org/favicon.ico');
});
