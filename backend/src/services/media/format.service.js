import { ValidationError } from '../../utils/errors.js';

const VIDEO_CONTAINERS = new Set(['mp4', 'webm', 'mkv', 'mov', 'flv', '3gp']);
const AUDIO_CONTAINERS = new Set(['m4a', 'mp3', 'opus', 'ogg', 'weba', 'wav', 'aac']);
const FORMAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:+-]{0,119}$/;

/** `avc1.640028` -> `avc1`, `mp4a.40.2` -> `mp4a`, `opus` -> `opus` */
export function normalizeCodec(codec) {
  if (!codec || codec === 'none' || codec === 'unknown') return null;
  const base = String(codec).split('.')[0].trim().toLowerCase();
  if (!base || base === 'none') return null;
  if (base === 'avc1' || base === 'h264') return 'h264';
  if (base === 'hev1' || base === 'hvc1' || base === 'h265') return 'h265';
  if (base === 'vp09' || base === 'vp9') return 'vp9';
  if (base === 'av01' || base === 'av1') return 'av1';
  if (base === 'mp4a') return 'aac';
  if (base === 'opus') return 'opus';
  if (base === 'vorbis') return 'vorbis';
  return base;
}

function readNumber(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) return candidate;
  }
  return null;
}

function readResolution(format) {
  const width = readNumber(format.width);
  const height = readNumber(format.height);
  if (width && height) return { width, height, label: `${height}p` };
  if (height) return { width: null, height, label: `${height}p` };
  if (typeof format.resolution === 'string' && format.resolution !== 'audio only') {
    const match = format.resolution.match(/(\d{2,5})x(\d{2,5})/);
    if (match) {
      const w = Number(match[1]);
      const h = Number(match[2]);
      return { width: w, height: h, label: `${h}p` };
    }
  }
  return { width: null, height: null, label: null };
}

function readSize(format) {
  const exact = readNumber(format.filesize);
  if (exact) return { bytes: exact, estimate: false };
  const approximate = readNumber(format.filesize_approx);
  if (approximate) return { bytes: approximate, estimate: true };
  return { bytes: null, estimate: false };
}

function isStoryboard(format) {
  const note = String(format.format_note ?? '').toLowerCase();
  const ext = String(format.ext ?? '').toLowerCase();
  return note.includes('storyboard') || ext === 'mhtml' || (format.vcodec === 'none' && format.acodec === 'none');
}

function containerOf(format) {
  const ext = String(format.ext ?? '').toLowerCase();
  if (VIDEO_CONTAINERS.has(ext) || AUDIO_CONTAINERS.has(ext)) return ext;
  return 'mp4';
}

function labelFor({ kind, resolution, bitrateKbps, container, codec, requiresMux }) {
  const parts = [];
  if (kind === 'audio') {
    parts.push(bitrateKbps ? `${bitrateKbps} kbps` : 'Audio');
  } else {
    parts.push(resolution.label ?? 'Video');
  }
  parts.push(container.toUpperCase());
  if (codec) parts.push(codec);
  if (requiresMux) parts.push('muxed');
  return parts.join(' · ');
}

/**
 * Converts a raw `yt-dlp -J` format list into the MediaDock catalogue.
 *
 * Rules that keep this honest:
 *  - only formats actually returned by the tool are exposed (no invented ladder of 144p..4K);
 *  - separate video-only and audio-only streams are surfaced as such;
 *  - a combined "video + best audio" entry is only offered when a separate audio stream exists;
 *  - DRM-protected and live formats are excluded and reported as limitations.
 *
 * @param {any[]} rawFormats
 * @param {{ maxFileSizeBytes: number, maxHeight?: number }} options
 */
export function mapYtDlpFormats(rawFormats, { maxFileSizeBytes, maxHeight } = {}) {
  const limitations = [];
  const videoFormats = [];
  const audioFormats = [];
  const seen = new Set();

  const usable = (Array.isArray(rawFormats) ? rawFormats : []).filter((format) => {
    if (!format || typeof format !== 'object') return false;
    if (isStoryboard(format)) return false;
    if (!format.url && !format.fragment_base_url) {
      limitations.push('Some streams could not be resolved to a direct source.');
      return false;
    }
    if (format.has_drm) {
      limitations.push('DRM-protected streams are not supported and were excluded.');
      return false;
    }
    if (format.is_live || format.live_status === 'is_live') {
      limitations.push('Live streams cannot be downloaded until the broadcast ends.');
      return false;
    }
    return true;
  });

  const audioStreams = usable.filter((format) => format.acodec && format.acodec !== 'none' && (!format.vcodec || format.vcodec === 'none'));

  for (const format of usable) {
    const hasVideo = Boolean(format.vcodec && format.vcodec !== 'none');
    const hasAudio = Boolean(format.acodec && format.acodec !== 'none');
    if (!hasVideo && !hasAudio) continue;

    const container = containerOf(format);
    const resolution = readResolution(format);
    const size = readSize(format);
    const videoCodec = hasVideo ? normalizeCodec(format.vcodec) : null;
    const audioCodec = hasAudio ? normalizeCodec(format.acodec) : null;
    const bitrateKbps = readNumber(format.tbr, format.abr, format.vbr);
    const fps = readNumber(format.fps);
    const tooLarge = size.bytes !== null && maxFileSizeBytes ? size.bytes > maxFileSizeBytes : false;
    const tooTall = maxHeight && resolution.height && resolution.height > maxHeight;

    if (hasVideo && hasAudio) {
      const id = `yt:${format.format_id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      videoFormats.push({
        id,
        kind: 'video+audio',
        container,
        label: labelFor({ kind: 'video', resolution, bitrateKbps, container, codec: videoCodec }),
        resolution,
        videoCodec,
        audioCodec,
        fps,
        bitrateKbps,
        fileSizeBytes: size.bytes,
        fileSizeIsEstimate: size.estimate,
        hasAudio: true,
        downloadable: !tooLarge && !tooTall,
        requiresMux: false,
        qualityRank: (resolution.height ?? 0) * 1000 + (bitrateKbps ?? 0),
        notes: [
          ...(tooLarge ? [`Exceeds the ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB limit for this server.`] : []),
          ...(tooTall ? [`Above the ${maxHeight}p limit for this server.`] : []),
        ],
      });
      continue;
    }

    if (hasVideo) {
      // Offer it as a merged option only if a separate audio stream exists to pair it with.
      if (audioStreams.length === 0) {
        limitations.push('This media has no separate audio stream, so video-only formats cannot be completed with sound.');
        continue;
      }
      const id = `yt:${format.format_id}+bestaudio`;
      if (seen.has(id)) continue;
      const bestAudio = audioStreams[0];
      const audioSize = readSize(bestAudio).bytes;
      const mergedSize = size.bytes !== null && audioSize !== null ? size.bytes + audioSize : size.bytes;
      const mergedTooLarge = mergedSize !== null && maxFileSizeBytes ? mergedSize > maxFileSizeBytes : false;
      seen.add(id);
      videoFormats.push({
        id,
        kind: 'video+audio',
        container: container === 'mp4' || container === 'webm' ? container : 'mp4',
        label: labelFor({ kind: 'video', resolution, bitrateKbps, container, codec: videoCodec, requiresMux: true }),
        resolution,
        videoCodec,
        audioCodec: normalizeCodec(bestAudio.acodec),
        fps,
        bitrateKbps,
        fileSizeBytes: mergedSize,
        fileSizeIsEstimate: size.estimate || true,
        hasAudio: true,
        downloadable: !mergedTooLarge && !tooTall,
        requiresMux: true,
        qualityRank: (resolution.height ?? 0) * 1000 + (bitrateKbps ?? 0),
        notes: [
          'Video and audio are delivered as separate streams and are muxed server-side with FFmpeg.',
          ...(mergedTooLarge ? [`Exceeds the ${Math.round(maxFileSizeBytes / (1024 * 1024))} MB limit for this server.`] : []),
        ],
      });
      continue;
    }

    // Audio-only
    const id = `yt:${format.format_id}`;
    if (seen.has(id)) continue;
    const sizeOk = !(size.bytes !== null && maxFileSizeBytes && size.bytes > maxFileSizeBytes);
    seen.add(id);
    audioFormats.push({
      id,
      kind: 'audio',
      container: AUDIO_CONTAINERS.has(container) ? container : 'm4a',
      label: labelFor({ kind: 'audio', resolution, bitrateKbps, container, codec: audioCodec }),
      resolution: { width: null, height: null, label: null },
      videoCodec: null,
      audioCodec,
      fps: null,
      bitrateKbps,
      fileSizeBytes: size.bytes,
      fileSizeIsEstimate: size.estimate,
      hasAudio: true,
      downloadable: sizeOk,
      requiresMux: false,
      qualityRank: bitrateKbps ?? 0,
      notes: [],
    });
  }

  videoFormats.sort((a, b) => b.qualityRank - a.qualityRank);
  audioFormats.sort((a, b) => b.qualityRank - a.qualityRank);

  return { videoFormats, audioFormats, limitations: [...new Set(limitations)] };
}

/**
 * Validates a client-supplied format id before it can reach a subprocess argument or a filesystem
 * path. Ids are re-resolved against a fresh catalogue by the job pipeline.
 */
export function parseFormatId(formatId) {
  if (typeof formatId !== 'string' || !FORMAT_ID_PATTERN.test(formatId) || formatId.includes('..')) {
    throw new ValidationError('The selected format id is not valid.', { field: 'formatId' });
  }
  const [prefix, ...rest] = formatId.split(':');
  const selector = rest.join(':');
  if (!selector) throw new ValidationError('The selected format id is not valid.', { field: 'formatId' });
  return { platform: prefix, selector };
}

export function findFormat(catalogue, formatId) {
  const all = [...(catalogue.videoFormats ?? []), ...(catalogue.audioFormats ?? [])];
  return all.find((format) => format.id === formatId) ?? null;
}

export function summarizeFormats(catalogue) {
  const video = catalogue.videoFormats ?? [];
  const audio = catalogue.audioFormats ?? [];
  return {
    videoCount: video.length,
    audioCount: audio.length,
    hasDownloadable: [...video, ...audio].some((format) => format.downloadable),
    maxHeight: video.reduce((max, format) => Math.max(max, format.resolution?.height ?? 0), 0) || null,
    audioOnlyAvailable: audio.some((format) => format.downloadable),
  };
}

export const formatConstants = { VIDEO_CONTAINERS, AUDIO_CONTAINERS, FORMAT_ID_PATTERN };
