// On-demand page probe reading title metadata and media/subtitle elements (spec §3, §5).
(() => {
  const metaContent = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() || '';

  let videoTitle = '';
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(script.textContent || '');
      const items = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
      const vid = items.find((i) => i && String(i['@type'] || '').toLowerCase().includes('video'));
      if (vid?.name) {
        videoTitle = String(vid.name).trim();
        break;
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }

  const ogTitle = metaContent('meta[property="og:title"]');
  const twitterTitle = metaContent('meta[name="twitter:title"]');
  const heading = document.querySelector('h1')?.textContent?.trim() || '';

  const media = [];
  const tracks = [];
  const seen = new Set();

  for (const el of document.querySelectorAll('video, audio')) {
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const urls = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map((s) => s.src)];
    for (const u of urls) {
      if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
        seen.add(u);
        media.push({ url: u, durationSeconds: dur });
      }
    }
    for (const tr of el.querySelectorAll('track')) {
      if (tr.src && /^https?:\/\//i.test(tr.src) && !seen.has(tr.src)) {
        seen.add(tr.src);
        tracks.push({
          url: tr.src,
          language: tr.srclang || '',
          label: tr.label || tr.srclang || 'Subtitles',
          kind: tr.kind || 'subtitles',
        });
      }
    }
  }

  return { pageUrl: location.href, videoTitle, ogTitle, twitterTitle, heading, media, tracks };
})();
