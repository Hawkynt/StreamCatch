// Pure HLS (RFC 8216) and MPEG-DASH (ISO/IEC 23009-1) manifest parsers with strict DRM detection
// (spec §3.2, §3.3). Never circumvents DRM; DRM-marked streams are tagged drm=true and refused.

export const DRM_SYSTEM_IDS = new Map([
  ['edef8ba9-79d6-4ace-a3c8-27dcd51d21ed', 'Widevine'],
  ['9a04f079-9840-4286-ab92-e65be0885f95', 'PlayReady'],
  ['94ce86fb-07ff-4f43-adb8-93d2fa968ca2', 'FairPlay'],
  ['5e629af5-38da-4063-8977-97ffbd9902d4', 'Marlin'],
  ['f239e769-efa3-4850-9c16-a903c6932efb', 'Adobe Primetime'],
]);

function resolveUrl(href, baseUrl) {
  if (!href) return '';
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

function parseAttributeList(raw) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = m[3] !== undefined ? m[3] : m[2].trim();
  }
  return attrs;
}

function detectHlsDrm(keyAttrs) {
  const method = (keyAttrs.METHOD || 'NONE').toUpperCase();
  const keyformat = (keyAttrs.KEYFORMAT || '').toLowerCase();
  if (keyformat.includes('com.apple.streamingkeydelivery') || keyformat.includes('fairplay')) {
    return 'FairPlay DRM (SAMPLE-AES)';
  }
  if (keyformat.includes('com.microsoft.playready') || keyformat.includes('9a04f079-9840-4286-ab92-e65be0885f95')) {
    return 'PlayReady DRM';
  }
  if (keyformat.includes('edef8ba9-79d6-4ace-a3c8-27dcd51d21ed') || keyformat.includes('widevine')) {
    return 'Widevine DRM';
  }
  if (method === 'SAMPLE-AES' || method === 'SAMPLE-AES-CTR' || method === 'SAMPLE-AES-CENC') {
    return `DRM-protected HLS (${method})`;
  }
  if (keyformat && keyformat !== 'identity') {
    return `DRM-protected HLS (${keyAttrs.KEYFORMAT})`;
  }
  return null;
}

export function parseHlsManifest(text, baseUrl) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  const variants = [];
  const audioTracks = [];
  const subtitleTracks = [];
  const segments = [];
  let kind = 'media';
  let mediaSequence = 0;
  let seqIndex = 0;
  let initUrl = null;
  let currentKey = null;
  let pendingStreamInf = null;
  let pendingExtinf = null;
  let pendingByteRange = null;
  let durationSeconds = 0;
  let encrypted = 'none';
  let drm = false;
  let drmReason = null;
  let hasEndlist = false;
  let playlistType = '';
  let targetDuration = 4;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      kind = 'master';
      pendingStreamInf = parseAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA:')) {
      kind = 'master';
      const a = parseAttributeList(line.slice('#EXT-X-MEDIA:'.length));
      const type = (a.TYPE || '').toUpperCase();
      const item = {
        groupId: a['GROUP-ID'] || '',
        name: a.NAME || a.LANGUAGE || 'Track',
        language: a.LANGUAGE || '',
        default: a.DEFAULT === 'YES',
        autoselect: a.AUTOSELECT === 'YES',
        channels: a.CHANNELS || '',
        url: a.URI ? resolveUrl(a.URI, baseUrl) : '',
      };
      if (type === 'AUDIO') audioTracks.push(item);
      else if (type === 'SUBTITLES' || type === 'CLOSED-CAPTIONS') subtitleTracks.push(item);
      continue;
    }
    if (line.startsWith('#EXT-X-SESSION-KEY:') || line.startsWith('#EXT-X-KEY:')) {
      const prefix = line.startsWith('#EXT-X-SESSION-KEY:') ? '#EXT-X-SESSION-KEY:' : '#EXT-X-KEY:';
      const a = parseAttributeList(line.slice(prefix.length));
      const reason = detectHlsDrm(a);
      if (reason) {
        drm = true;
        drmReason = drmReason || reason;
      } else {
        const method = (a.METHOD || 'NONE').toUpperCase();
        if (method === 'NONE') {
          currentKey = null;
        } else if (method === 'AES-128') {
          encrypted = 'aes-128';
          currentKey = {
            method: 'AES-128',
            uri: a.URI ? resolveUrl(a.URI, baseUrl) : '',
            iv: a.IV || null,
          };
        }
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const n = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10);
      if (Number.isFinite(n)) mediaSequence = n;
      continue;
    }
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const n = parseFloat(line.slice('#EXT-X-TARGETDURATION:'.length));
      if (Number.isFinite(n) && n > 0) targetDuration = n;
      continue;
    }
    if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      playlistType = line.slice('#EXT-X-PLAYLIST-TYPE:'.length).trim().toUpperCase();
      continue;
    }
    if (line === '#EXT-X-ENDLIST') {
      hasEndlist = true;
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttributeList(line.slice('#EXT-X-MAP:'.length));
      if (a.URI) initUrl = resolveUrl(a.URI, baseUrl);
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const rawDur = line.slice('#EXTINF:'.length).split(',')[0];
      const d = parseFloat(rawDur);
      pendingExtinf = Number.isFinite(d) ? d : 0;
      continue;
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      continue;
    }
    if (line.startsWith('#')) continue;

    const resolved = resolveUrl(line, baseUrl);
    if (pendingStreamInf) {
      const res = (pendingStreamInf.RESOLUTION || '').split('x');
      const width = res.length === 2 ? parseInt(res[0], 10) || 0 : 0;
      const height = res.length === 2 ? parseInt(res[1], 10) || 0 : 0;
      variants.push({
        id: `hls_${variants.length}`,
        bandwidth: parseInt(pendingStreamInf.BANDWIDTH || '0', 10) || 0,
        averageBandwidth: parseInt(pendingStreamInf['AVERAGE-BANDWIDTH'] || '0', 10) || 0,
        width,
        height,
        frameRate: pendingStreamInf['FRAME-RATE'] ? parseFloat(pendingStreamInf['FRAME-RATE']) : 0,
        codecs: pendingStreamInf.CODECS || '',
        audioGroup: pendingStreamInf.AUDIO || '',
        subtitlesGroup: pendingStreamInf.SUBTITLES || '',
        url: resolved,
      });
      pendingStreamInf = null;
      continue;
    }
    if (pendingExtinf !== null) {
      durationSeconds += pendingExtinf;
      segments.push({
        sequence: mediaSequence + seqIndex,
        duration: pendingExtinf,
        url: resolved,
        byteRange: pendingByteRange,
        key: currentKey ? { ...currentKey } : null,
      });
      seqIndex += 1;
      pendingExtinf = null;
      pendingByteRange = null;
    }
  }

  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

  const isLive = kind === 'media' && !hasEndlist && playlistType !== 'VOD';

  return {
    streamType: 'hls',
    kind,
    isLive,
    targetDuration,
    drm,
    drmReason,
    encrypted,
    durationSeconds: Math.round(durationSeconds * 1000) / 1000,
    mediaSequence,
    initUrl,
    variants,
    audioTracks,
    subtitleTracks,
    segments,
  };
}

export function parseIso8601Duration(str) {
  if (!str) return 0;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(str.trim());
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  const secs = Number(m[4] || 0);
  return Math.round((days * 86400 + hours * 3600 + mins * 60 + secs) * 1000) / 1000;
}

function parseXmlAttributes(attrStr) {
  const attrs = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr || '')) !== null) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function findElements(xml, tagName) {
  const results = [];
  const openRe = new RegExp(`<${tagName}\\b([^>]*?)(\\/)?\\s*>`, 'gi');
  let m;
  while ((m = openRe.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(m[1]);
    if (m[2] === '/') {
      results.push({ attrs, inner: '' });
      continue;
    }
    const closeTag = `</${tagName}>`;
    const endIdx = xml.indexOf(closeTag, openRe.lastIndex);
    if (endIdx < 0) {
      results.push({ attrs, inner: '' });
    } else {
      const inner = xml.slice(openRe.lastIndex, endIdx);
      results.push({ attrs, inner });
      openRe.lastIndex = endIdx + closeTag.length;
    }
  }
  return results;
}

function firstTagText(xml, tagName) {
  const els = findElements(xml, tagName);
  return els.length > 0 ? els[0].inner.trim() : '';
}

function expandDashTemplate(template, vars) {
  if (!template) return '';
  return template.replace(/\$([^$]*)\$/g, (_, token) => {
    if (token === '') return '$';
    const fmtIdx = token.indexOf('%');
    const name = fmtIdx >= 0 ? token.slice(0, fmtIdx) : token;
    const fmt = fmtIdx >= 0 ? token.slice(fmtIdx + 1) : '';
    const val = vars[name];
    if (val === undefined || val === null) return `$${token}$`;
    if (fmt) {
      const widthMatch = /^0?(\d+)d$/.exec(fmt);
      if (widthMatch) return String(val).padStart(parseInt(widthMatch[1], 10), '0');
    }
    return String(val);
  });
}

function detectDashDrm(xml) {
  const cps = findElements(xml, 'ContentProtection');
  for (const cp of cps) {
    const scheme = (cp.attrs.schemeIdUri || '').toLowerCase();
    for (const [uuid, name] of DRM_SYSTEM_IDS.entries()) {
      if (scheme.includes(uuid)) return `${name} DRM`;
    }
    if (scheme === 'urn:mpeg:dash:mp4protection:2011') {
      const val = (cp.attrs.value || '').toLowerCase();
      if (val === 'cenc' || val === 'cbcs' || val === 'cens' || val === 'cbc1') {
        return `MPEG-DASH CENC DRM (${val})`;
      }
    }
  }
  return null;
}

function directBaseUrl(xml, childTags) {
  let stripped = xml;
  for (const tag of childTags) {
    stripped = stripped.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
  }
  return firstTagText(stripped, 'BaseURL');
}

export function parseDashManifest(xmlText, baseUrl) {
  const xml = String(xmlText || '');
  const mpdEl = findElements(xml, 'MPD')[0];
  const durationSeconds = parseIso8601Duration(mpdEl?.attrs?.mediaPresentationDuration || '');
  const isLive = (mpdEl?.attrs?.type || 'static').toLowerCase() === 'dynamic';
  const refreshSeconds = parseIso8601Duration(mpdEl?.attrs?.minimumUpdatePeriod || '') || (isLive ? 2 : 0);
  const mpdBase = directBaseUrl(mpdEl?.inner || xml, ['Period']);
  const rootBase = mpdBase ? resolveUrl(mpdBase, baseUrl) : baseUrl;

  let drmReason = detectDashDrm(xml);
  const drm = Boolean(drmReason);

  const variants = [];
  const audioTracks = [];
  const subtitleTracks = [];

  for (const asEl of findElements(xml, 'AdaptationSet')) {
    const asAttrs = asEl.attrs;
    const asMime = (asAttrs.mimeType || '').toLowerCase();
    const asContentType = (asAttrs.contentType || '').toLowerCase();
    const asLang = asAttrs.lang || '';
    const asLabel = asAttrs.label || asLang || '';
    const asTemplates = findElements(asEl.inner, 'SegmentTemplate');
    const asTemplate = asTemplates.length > 0 ? asTemplates[0] : null;
    const asBaseText = directBaseUrl(asEl.inner, ['Representation']);
    const asBase = asBaseText ? resolveUrl(asBaseText, rootBase) : rootBase;

    for (const repEl of findElements(asEl.inner, 'Representation')) {
      const rAttrs = repEl.attrs;
      const mime = (rAttrs.mimeType || asMime).toLowerCase();
      const contentType = asContentType || (mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('text/') || mime.includes('vtt') || mime.includes('ttml') ? 'text' : '');
      const repBaseText = firstTagText(repEl.inner, 'BaseURL');
      const repBase = repBaseText ? resolveUrl(repBaseText, asBase) : asBase;

      const repTemplates = findElements(repEl.inner, 'SegmentTemplate');
      const segTemplate = repTemplates.length > 0 ? repTemplates[0] : asTemplate;
      const segLists = findElements(repEl.inner, 'SegmentList');

      let initUrl = null;
      let segments = [];
      let directUrl = repBaseText ? repBase : '';

      if (segTemplate) {
        const st = segTemplate.attrs;
        const vars = {
          RepresentationID: rAttrs.id || '',
          Bandwidth: rAttrs.bandwidth || '0',
        };
        if (st.initialization) {
          initUrl = resolveUrl(expandDashTemplate(st.initialization, vars), repBase);
        }
        const timescale = parseInt(st.timescale || '1', 10) || 1;
        const startNumber = parseInt(st.startNumber || '1', 10) || 1;
        const timelineEls = findElements(segTemplate.inner, 'S');
        if (timelineEls.length > 0 && st.media) {
          let t = 0;
          let num = startNumber;
          for (const sEl of timelineEls) {
            if (sEl.attrs.t !== undefined) t = parseInt(sEl.attrs.t, 10) || 0;
            const d = parseInt(sEl.attrs.d || '0', 10) || 0;
            const r = parseInt(sEl.attrs.r || '0', 10) || 0;
            const count = r >= 0 ? r + 1 : 1;
            for (let i = 0; i < count; i++) {
              segments.push({
                sequence: num,
                duration: d / timescale,
                url: resolveUrl(expandDashTemplate(st.media, { ...vars, Number: num, Time: t }), repBase),
              });
              t += d;
              num += 1;
            }
          }
        } else if (st.media && st.duration && durationSeconds > 0) {
          const segDur = (parseInt(st.duration, 10) || 0) / timescale;
          if (segDur > 0) {
            const count = Math.ceil(durationSeconds / segDur);
            for (let i = 0; i < count; i++) {
              const num = startNumber + i;
              segments.push({
                sequence: num,
                duration: segDur,
                url: resolveUrl(expandDashTemplate(st.media, { ...vars, Number: num, Time: i * parseInt(st.duration, 10) }), repBase),
              });
            }
          }
        }
      } else if (segLists.length > 0) {
        const initEl = findElements(segLists[0].inner, 'Initialization')[0];
        if (initEl?.attrs?.sourceURL) initUrl = resolveUrl(initEl.attrs.sourceURL, repBase);
        for (const [idx, uEl] of findElements(segLists[0].inner, 'SegmentURL').entries()) {
          if (uEl.attrs.media) {
            segments.push({ sequence: idx + 1, url: resolveUrl(uEl.attrs.media, repBase) });
          }
        }
      }

      const common = {
        id: rAttrs.id || `${contentType}_${variants.length + audioTracks.length + subtitleTracks.length}`,
        bandwidth: parseInt(rAttrs.bandwidth || '0', 10) || 0,
        codecs: rAttrs.codecs || asAttrs.codecs || '',
        mimeType: mime,
        url: directUrl || (segments[0]?.url || initUrl || ''),
        initUrl,
        segments,
      };

      if (contentType === 'video') {
        variants.push({
          ...common,
          width: parseInt(rAttrs.width || asAttrs.width || '0', 10) || 0,
          height: parseInt(rAttrs.height || asAttrs.height || '0', 10) || 0,
          frameRate: rAttrs.frameRate ? parseFloat(rAttrs.frameRate) : 0,
        });
      } else if (contentType === 'audio') {
        audioTracks.push({
          ...common,
          language: asLang,
          name: asLabel || asLang || common.id,
        });
      } else if (contentType === 'text') {
        subtitleTracks.push({
          ...common,
          language: asLang,
          name: asLabel || asLang || common.id,
          format: mime.includes('ttml') ? 'ttml' : 'vtt',
        });
      }
    }
  }

  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));

  return {
    streamType: 'dash',
    isLive,
    refreshSeconds,
    drm,
    drmReason,
    durationSeconds,
    variants,
    audioTracks,
    subtitleTracks,
  };
}

export function sniffManifestText(text, url) {
  if (!text || typeof text !== 'string') return null;
  const head = text.slice(0, 512).trimStart();
  if (head.startsWith('#EXTM3U')) {
    return parseHlsManifest(text, url);
  }
  if (head.includes('<MPD') || head.includes('<mpd')) {
    return parseDashManifest(text, url);
  }
  return null;
}
