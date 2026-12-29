// Shared companion protocol constants, version checks, shell commands and download-job validation (spec §6, §8).

export const COMPANION_HEADER = 'X-StreamCatch';
export const DEFAULT_PORT = 8770;
export const EXPECTED_COMPANION_VERSION = '0.1.0';
export const EXPECTED_PROTOCOL_VERSION = 7;
export const CONTAINERS = Object.freeze(['mkv', 'mp4', 'webm', 'mov', 'avi', 'ts', 'flv']);
export const CONTAINER_LABELS = Object.freeze({
  mkv: 'MKV (Matroska — lossless all codecs, subs & cover art)',
  mp4: 'MP4 (MPEG-4 + faststart, subs & cover art)',
  webm: 'WebM (VP9/AV1/Opus web container)',
  mov: 'MOV (QuickTime + faststart & cover art)',
  avi: 'AVI (Audio Video Interleave — legacy players)',
  ts: 'TS (MPEG-TS transport stream)',
  flv: 'FLV (Flash Video container)',
});

function parseSemver(v) {
  const clean = String(v || '0.0.0').trim().replace(/^v/i, '').split(/[+-]/)[0];
  const parts = clean.split('.').map((n) => parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

export function evaluateCompanionStatus(status, expected = {}) {
  const expectedVersion = expected.version || EXPECTED_COMPANION_VERSION;
  const expectedProtocol = Number.isInteger(expected.protocolVersion)
    ? expected.protocolVersion
    : EXPECTED_PROTOCOL_VERSION;

  if (!status?.ok) {
    return {
      state: 'offline',
      outdated: false,
      runningVersion: null,
      runningProtocol: 0,
      expectedVersion,
      expectedProtocol,
      label: 'Companion offline',
      hint: `Companion is not reachable (expected v${expectedVersion}, proto ${expectedProtocol}). Start it with the command below or run install-host for autostart.`,
    };
  }

  const runningVersion = String(status.version || '0.0.0');
  const runningProtocol = Number.isInteger(status.protocolVersion) ? status.protocolVersion : 1;
  const verBehind = compareSemver(runningVersion, expectedVersion) < 0;
  const protoBehind = runningProtocol < expectedProtocol;

  if (verBehind || protoBehind) {
    return {
      state: 'outdated',
      outdated: true,
      runningVersion,
      runningProtocol,
      expectedVersion,
      expectedProtocol,
      label: `Companion v${runningVersion} (proto ${runningProtocol} < ${expectedProtocol} — outdated)`,
      hint: `Running companion v${runningVersion} (proto ${runningProtocol}), extension expects v${expectedVersion} (proto ${expectedProtocol}). Restart the companion to activate newer fixes.`,
    };
  }

  return {
    state: 'ok',
    outdated: false,
    runningVersion,
    runningProtocol,
    expectedVersion,
    expectedProtocol,
    label: `Companion v${runningVersion}${status.ffmpeg ? ' · FFmpeg' : ' · no FFmpeg'}`,
    hint: `Companion v${runningVersion} (proto ${runningProtocol}) is up to date.`,
  };
}

export function detectShellProfile(platformHint = '') {
  const s = String(platformHint || '').toLowerCase();
  if (/\b(?:windows|win32|win64|winnt|mingw|cygwin)\b/.test(s)) return 'pwsh';
  return 'sh';
}

function quoteSh(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

function quoteDouble(s) {
  return `"${String(s).replace(/"/g, '')}"`;
}

function quotePwshSingle(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

export function buildCompanionCommands({
  action = 'start',
  shell = 'sh',
  port = DEFAULT_PORT,
  scriptPath = '',
} = {}) {
  const safePort = Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) <= 65535
    ? Number(port)
    : DEFAULT_PORT;
  const defaultPath = shell === 'sh' ? 'companion/streamcatch.py' : 'companion\\streamcatch.py';
  const path = String(scriptPath || '').trim() || defaultPath;
  const act = action === 'restart' ? 'restart' : 'start';
  const sh = shell === 'pwsh' || shell === 'cmd' ? shell : 'sh';

  const shellNames = {
    sh: 'a terminal (sh/bash/zsh)',
    pwsh: 'PowerShell (pwsh)',
    cmd: 'Command Prompt (cmd)',
  };
  const instruction = `Open ${shellNames[sh]}, paste this command, and press Enter to ${act} the companion:`;

  if (sh === 'sh') {
    const q = quoteSh(path);
    const command = act === 'restart'
      ? `pkill -f 'streamcatch\\.py serve' 2>/dev/null || true; sleep 0.3; nohup python3 ${q} serve --port ${safePort} >/dev/null 2>&1 &`
      : `python3 ${q} serve --port ${safePort}`;
    return { shell: 'sh', action: act, port: safePort, scriptPath: path, command, instruction };
  }

  if (sh === 'pwsh') {
    const q = quoteDouble(path);
    const arg0 = quotePwshSingle(q);
    const command = act === 'restart'
      ? `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*streamcatch.py*serve*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Start-Process -WindowStyle Hidden python -ArgumentList ${arg0},'serve','--port','${safePort}'`
      : `python ${q} serve --port ${safePort}`;
    return { shell: 'pwsh', action: act, port: safePort, scriptPath: path, command, instruction };
  }

  const q = quoteDouble(path);
  const command = act === 'restart'
    ? `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*streamcatch.py*serve*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" & start "" /b python ${q} serve --port ${safePort}`
    : `python ${q} serve --port ${safePort}`;
  return { shell: 'cmd', action: act, port: safePort, scriptPath: path, command, instruction };
}

export function buildComponentInstallCommands({
  component = 'ffmpeg',
  shell = 'sh',
  platform = 'linux',
} = {}) {
  const comp = component === 'yt-dlp' ? 'yt-dlp' : 'ffmpeg';
  const sh = shell === 'pwsh' || shell === 'cmd' ? shell : 'sh';
  const plat = String(platform || '').toLowerCase();
  const isMac = plat.includes('darwin') || plat.includes('mac');

  const shellNames = {
    sh: isMac ? 'Terminal (Homebrew)' : 'a terminal (sh/bash/zsh)',
    pwsh: 'PowerShell (pwsh)',
    cmd: 'Command Prompt (cmd)',
  };
  const instruction = `Open ${shellNames[sh]}, paste this command, and press Enter to install ${comp}:`;

  if (sh === 'sh') {
    if (comp === 'ffmpeg') {
      const command = isMac
        ? 'brew install ffmpeg'
        : '(command -v apt-get >/dev/null && sudo apt-get update && sudo apt-get install -y ffmpeg) || (command -v dnf >/dev/null && sudo dnf install -y ffmpeg) || (command -v pacman >/dev/null && sudo pacman -S --noconfirm ffmpeg)';
      return { component: comp, shell: 'sh', command, instruction };
    }
    const command = isMac
      ? 'brew install yt-dlp'
      : 'python3 -m pip install --user -U yt-dlp || (command -v apt-get >/dev/null && sudo apt-get install -y yt-dlp) || (command -v pacman >/dev/null && sudo pacman -S --noconfirm yt-dlp)';
    return { component: comp, shell: 'sh', command, instruction };
  }

  const pkg = comp === 'ffmpeg' ? 'Gyan.FFmpeg' : 'yt-dlp.yt-dlp';
  const command = `winget install -e --id ${pkg}`;
  return { component: comp, shell: sh, command, instruction };
}

export function resolveEffectiveUserAgent({
  mode = 'browser',
  browserUserAgent = '',
  requestUserAgent = '',
  customUserAgent = '',
} = {}) {
  switch (mode) {
    case 'companion':
      return null;
    case 'request':
      return String(requestUserAgent || '').trim() || null;
    case 'custom': {
      const custom = String(customUserAgent || '').trim();
      return custom || String(browserUserAgent || requestUserAgent || '').trim() || null;
    }
    case 'browser':
    default:
      return String(browserUserAgent || requestUserAgent || '').trim() || null;
  }
}

export function formatConcurrencyBadge({
  requested = 'auto',
  effective = 8,
  autoAdjusted = false,
  reason = null,
} = {}) {
  const eff = Number.isFinite(Number(effective)) ? Number(effective) : 1;
  const reqStr = requested === 'auto' ? 'auto' : String(requested ?? eff);
  const isAutoDerived = Boolean(autoAdjusted || requested === 'auto');
  const text = isAutoDerived ? `⚡ ${eff}` : `${eff}`;
  const tooltip = isAutoDerived
    ? `Auto-derived: ${eff} concurrent segment${eff === 1 ? '' : 's'} (requested ${reqStr})${reason ? ` — ${reason}` : ''}`
    : `${eff} concurrent segment${eff === 1 ? '' : 's'}`;
  return {
    text,
    isAutoDerived,
    className: isAutoDerived ? 'conn-auto-derived' : '',
    tooltip,
  };
}

function cleanHostname(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  }
  return s.toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '');
}

function isSafeFaviconUrl(url) {
  const s = String(url || '').trim();
  return /^https?:\/\//i.test(s) || /^data:image\//i.test(s);
}

export function resolveHosterFavicon(job = {}) {
  const pageHost = cleanHostname(job?.pageHost || job?.metadata?.sourceUrl || '');
  const hosterHost = cleanHostname(job?.hosterHost || '');
  const mediaHost = cleanHostname(job?.host || job?.videoUrl || job?.sourceUrl || '');
  const displayHost = hosterHost || pageHost || mediaHost || '';
  const storedFavicon = isSafeFaviconUrl(job?.faviconUrl) ? String(job.faviconUrl).trim() : '';

  const isEmbeddedHoster = Boolean(hosterHost && pageHost && hosterHost !== pageHost);
  let primaryUrl = '';
  let fallbackUrl = '';

  if (isEmbeddedHoster) {
    primaryUrl = `https://${hosterHost}/favicon.ico`;
    fallbackUrl = storedFavicon || (pageHost ? `https://${pageHost}/favicon.ico` : '');
  } else if (storedFavicon) {
    primaryUrl = storedFavicon;
    fallbackUrl = displayHost ? `https://${displayHost}/favicon.ico` : '';
  } else if (displayHost) {
    primaryUrl = `https://${displayHost}/favicon.ico`;
    fallbackUrl = mediaHost && mediaHost !== displayHost ? `https://${mediaHost}/favicon.ico` : '';
  }
  if (fallbackUrl === primaryUrl) fallbackUrl = '';

  const letterMatch = displayHost.match(/[a-z0-9]/i);
  const monogram = letterMatch ? letterMatch[0].toUpperCase() : '?';
  const tipParts = [];
  if (displayHost) tipParts.push(`Hoster: ${displayHost}`);
  if (pageHost && pageHost !== displayHost) tipParts.push(`Page: ${pageHost}`);
  if (mediaHost && mediaHost !== displayHost && mediaHost !== pageHost) tipParts.push(`CDN: ${mediaHost}`);

  return {
    host: displayHost,
    pageHost,
    mediaHost,
    primaryUrl,
    fallbackUrl,
    monogram,
    tooltip: tipParts.join(' · ') || 'Stream hoster',
  };
}

export function validateDownloadJob(job) {
  if (!job || typeof job !== 'object') {
    return { valid: false, error: 'job payload must be an object' };
  }

  const audio = Array.isArray(job.audio) ? job.audio : [];
  const subtitles = Array.isArray(job.subtitles) ? job.subtitles : [];

  if (job.drm || job.video?.drm || audio.some((t) => t?.drm) || subtitles.some((t) => t?.drm)) {
    return { valid: false, error: 'DRM-protected streams cannot be downloaded' };
  }

  if (!CONTAINERS.includes(job.container || 'mkv')) {
    return { valid: false, error: `unsupported container: ${job.container} (expected one of: ${CONTAINERS.join(', ')})` };
  }

  if (!job.video && audio.length === 0 && subtitles.length === 0) {
    return { valid: false, error: 'select at least one video, audio, or subtitle track' };
  }

  const filename = String(job.filename || '').trim();
  if (!filename || filename.includes('..') || /[\\/]/.test(filename)) {
    return { valid: false, error: 'invalid filename: must not be empty or contain path separators' };
  }

  if (job.connections !== undefined && job.connections !== null) {
    const raw = job.connections;
    if (typeof raw === 'string' && raw.trim().toLowerCase() === 'auto') {
      // valid adaptive mode
    } else {
      const c = Number(raw);
      if (!Number.isInteger(c) || c < 1 || c > 128) {
        return { valid: false, error: "connections must be 'auto' or an integer between 1 and 128" };
      }
    }
  }

  return { valid: true, error: null };
}
