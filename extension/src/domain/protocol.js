// Shared companion protocol constants and download-job validation (spec §6, §8).

export const COMPANION_HEADER = 'X-StreamCatch';
export const DEFAULT_PORT = 8770;
export const CONTAINERS = Object.freeze(['mkv', 'mp4']);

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
    return { valid: false, error: `unsupported container: ${job.container} (expected mkv or mp4)` };
  }

  if (!job.video && audio.length === 0 && subtitles.length === 0) {
    return { valid: false, error: 'select at least one video, audio, or subtitle track' };
  }

  const filename = String(job.filename || '').trim();
  if (!filename || filename.includes('..') || /[\\/]/.test(filename)) {
    return { valid: false, error: 'invalid filename: must not be empty or contain path separators' };
  }

  if (job.connections !== undefined) {
    const c = Number(job.connections);
    if (!Number.isInteger(c) || c < 1 || c > 32) {
      return { valid: false, error: 'connections must be an integer between 1 and 32' };
    }
  }

  return { valid: true, error: null };
}
