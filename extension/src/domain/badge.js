// Pure toolbar badge state formatting and same-page vs document navigation rules (spec §9).

export function computeBadgeState(acceptedStreams) {
  const list = Array.isArray(acceptedStreams) ? acceptedStreams : [];
  const downloadable = list.filter((s) => !s?.drm).length;
  const drmCount = list.filter((s) => Boolean(s?.drm)).length;

  if (downloadable > 0) {
    const text = downloadable > 99 ? '99+' : String(downloadable);
    return {
      text,
      color: '#0EA5E9',
      textColor: '#FFFFFF',
      title: `StreamCatch — ${downloadable} ${downloadable === 1 ? 'stream' : 'streams'} detected`,
    };
  }

  if (drmCount > 0) {
    return {
      text: 'DRM',
      color: '#64748B',
      textColor: '#FFFFFF',
      title: `StreamCatch — ${drmCount} DRM-protected ${drmCount === 1 ? 'stream' : 'streams'} (unsupported)`,
    };
  }

  return {
    text: '',
    color: '#0EA5E9',
    textColor: '#FFFFFF',
    title: 'StreamCatch — no streams detected',
  };
}

export function isDocumentNavigation(prevUrl, nextUrl) {
  if (!prevUrl || !nextUrl) return Boolean(nextUrl && prevUrl !== nextUrl);
  try {
    const a = new URL(prevUrl);
    const b = new URL(nextUrl);
    return a.origin !== b.origin || a.pathname !== b.pathname || a.search !== b.search;
  } catch {
    return prevUrl !== nextUrl;
  }
}
