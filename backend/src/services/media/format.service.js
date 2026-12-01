import { ValidationError } from '../../utils/errors.js';
import { buildPlan, normalizeCodec } from '../processing/media-plan.js';

export { normalizeCodec };

const VIDEO_CONTAINERS = new Set(['mp4', 'webm', 'mkv', 'mov', 'flv', '3gp']);
const AUDIO_CONTAINERS = new Set(['m4a', 'mp3', 'opus', 'ogg', 'weba', 'wav', 'aac', 'webm']);
const MAX_FORMAT_ID_LENGTH = 120;
// `yt:137+140` (merged), `yt:18` (progressive), `yt:140` (audio), `yt:140|mp3` (audio output hint).
const FORMAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+|:-]{0,119}$/;
const SELECTOR_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,119}$/;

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

const CODEC_LABELS = {
  h264: 'H.264',
  h265: 'H.265',
  vp9: 'VP9',
  vp8: 'VP8',
  av1: 'AV1',
  aac: 'AAC',
  opus: 'Opus',
  vorbis: 'Vorbis',
  mp3: 'MP3',
};

function codecLabel(codec) {
  if (!codec) return null;
  return CODEC_LABELS[codec] ?? String(codec).toUpperCase();
}

function labelFor({ quality, container, videoCodec, audioCodec }) {
  const parts = [quality, String(container).toUpperCase()];
  const video = codecLabel(videoCodec);
  const audio = codecLabel(audioCodec);
  if (video && audio) parts.push(`${video} + ${audio}`);
  else if (video) parts.push(video);
  else if (audio) parts.push(audio);
  return parts.join(' · ');
}

/**
 * Converts a raw `yt-dlp -J` format list into the MediaDock catalogue.
 *
 * Honesty rules:
 *  - only formats actually returned by the tool are exposed (no invented 144p..4K ladder);
 *  - separate video-only and audio-only streams are surfaced as such;
 *  - a "video + best audio" entry is only offered when a separate audio stream exists;
 *  - every entry declares the container the pipeline can actually produce for its codecs, so the
 *    UI can never offer a combination FFmpeg would fail on (the Opus-in-MP4 class of bug);
 *  - DRM-protected and live formats are excluded and reported as limitations.
 *
 * @param {any[]} rawFormats
 * @param {{ maxFileSizeBytes?: number, maxHeight?: number, audioOutputs?: string[],
 *           availableEncoders?: string[] }} options
 */
export function mapYtDlpFormats(rawFormats, { maxFileSizeBytes, maxHeight, audioOutputs = ['m4a', 'mp3'], availableEncoders = null, idPrefix = 'yt' } = {}) {
  const limitations = [];
  const videoFormats = [];
  const audioFormats = [];
  const seen = new Set();
  const canEncode = (encoder) => !availableEncoders || availableEncoders.includes(encoder);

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

  const audioStreams = usable
    .filter((format) => format.acodec && format.acodec !== 'none' && (!format.vcodec || format.vcodec === 'none'))
    .sort((a, b) => readNumber(b.abr, b.tbr) ?? 0 - (readNumber(a.abr, a.tbr) ?? 0));
  const bestAudio = audioStreams[0] ?? null;

  for (const format of usable) {
    const hasVideo = Boolean(format.vcodec && format.vcodec !== 'none');
    const hasAudio = Boolean(format.acodec && format.acodec !== 'none');
    if (!hasVideo && !hasAudio) continue;

    const sourceContainer = containerOf(format);
    const resolution = readResolution(format);
    const size = readSize(format);
    const videoCodec = hasVideo ? normalizeCodec(format.vcodec) : null;
    const audioCodec = hasAudio ? normalizeCodec(format.acodec) : null;
    const bitrateKbps = readNumber(format.tbr, format.vbr, format.abr);
    const fps = readNumber(format.fps);
    const tooLarge = size.bytes !== null && maxFileSizeBytes ? size.bytes > maxFileSizeBytes : false;
    const tooTall = Boolean(maxHeight && resolution.height && resolution.height > maxHeight);

    if (hasVideo && hasAudio) {
      const plan = buildPlan({ videoCodec, audioCodec, requestedContainer: sourceContainer, hasVideo: true, hasAudio: true });
      const id = `${idPrefix}:${format.format_id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const notes = [];
      if (plan.audio === 'transcode') notes.push('Sound is prepared on the server so the file plays everywhere.');
      if (plan.container !== sourceContainer) notes.push(`Saved as ${plan.container.toUpperCase()} so the picture stays exactly as it is.`);
      if (tooLarge) notes.push(`Exceeds the ${Math.round((maxFileSizeBytes ?? 0) / (1024 * 1024))} MB limit for this server.`);
      if (tooTall) notes.push(`Above the ${maxHeight}p limit for this server.`);
      videoFormats.push({
        id,
        kind: 'video+audio',
        container: plan.container,
        extension: plan.extension,
        sourceContainer,
        label: labelFor({ quality: resolution.label ?? 'Video', container: plan.container, videoCodec, audioCodec }),
        qualityLabel: resolution.label ?? 'Video',
        resolution,
        videoCodec,
        audioCodec,
        fps,
        bitrateKbps,
        fileSizeBytes: size.bytes,
        fileSizeIsEstimate: size.estimate,
        hasAudio: true,
        videoOnly: false,
        downloadable: !tooLarge && !tooTall,
        requiresMux: false,
        audioTranscode: plan.audio === 'transcode',
        audioTarget: plan.audioTarget,
        streams: { video: format.format_id, audio: null },
        audioOutput: null,
        qualityRank: (resolution.height ?? 0) * 1000 + (bitrateKbps ?? 0),
        notes,
      });
      continue;
    }

    if (hasVideo) {
      if (!bestAudio) {
        limitations.push('This media has no separate audio stream, so video-only formats cannot be completed with sound.');
        continue;
      }
      const bestAudioCodec = normalizeCodec(bestAudio.acodec);
      const plan = buildPlan({ videoCodec, audioCodec: bestAudioCodec, requestedContainer: sourceContainer, hasVideo: true, hasAudio: true });
      const id = `${idPrefix}:${format.format_id}+${bestAudio.format_id}`;
      if (seen.has(id)) continue;
      const audioSize = readSize(bestAudio).bytes;
      const mergedSize = size.bytes !== null && audioSize !== null ? size.bytes + audioSize : size.bytes;
      const mergedEstimate = size.estimate || readSize(bestAudio).estimate;
      const mergedTooLarge = mergedSize !== null && maxFileSizeBytes ? mergedSize > maxFileSizeBytes : false;
      seen.add(id);
      const notes = ['Picture and sound are combined when the file is ready — the picture is never re-encoded.'];
      if (plan.audio === 'transcode') notes.push('Sound is prepared on the server so the file plays everywhere.');
      if (plan.container !== sourceContainer) notes.push(`Saved as ${plan.container.toUpperCase()} so the picture stays exactly as it is.`);
      if (mergedTooLarge) notes.push(`Exceeds the ${Math.round((maxFileSizeBytes ?? 0) / (1024 * 1024))} MB limit for this server.`);
      if (tooTall) notes.push(`Above the ${maxHeight}p limit for this server.`);
      videoFormats.push({
        id,
        kind: 'video+audio',
        container: plan.container,
        extension: plan.extension,
        sourceContainer,
        label: labelFor({ quality: resolution.label ?? 'Video', container: plan.container, videoCodec, audioCodec: bestAudioCodec }),
        qualityLabel: resolution.label ?? 'Video',
        resolution,
        videoCodec,
        audioCodec: bestAudioCodec,
        fps,
        bitrateKbps,
        fileSizeBytes: mergedSize,
        fileSizeIsEstimate: mergedEstimate,
        hasAudio: true,
        videoOnly: false,
        downloadable: !mergedTooLarge && !tooTall,
        requiresMux: true,
        audioTranscode: plan.audio === 'transcode',
        audioTarget: plan.audioTarget,
        streams: { video: format.format_id, audio: bestAudio.format_id },
        audioOutput: null,
        qualityRank: (resolution.height ?? 0) * 1000 + (bitrateKbps ?? 0),
        notes,
      });
      continue;
    }

    // Audio-only deliverables: one entry per container, sourced from the best *compatible*
    // stream so an M4A download copies the existing AAC track instead of re-encoding Opus.
    for (const output of audioOutputs) {
      const encoder = output === 'mp3' ? 'libmp3lame' : 'aac';
      if (!canEncode(encoder)) {
        limitations.push(`${output.toUpperCase()} output is unavailable because this server cannot encode it.`);
        continue;
      }
      const source = pickAudioStream(audioStreams, output);
      if (!source) continue;
      const sourceCodec = normalizeCodec(source.acodec);
      const plan = buildPlan({ videoCodec: null, audioCodec: sourceCodec, requestedContainer: output, hasVideo: false, hasAudio: true });
      const id = output === 'm4a' ? `${idPrefix}:${source.format_id}` : `${idPrefix}:${source.format_id}|${output}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const sourceSize = readSize(source);
      const sourceBitrate = readNumber(source.abr, source.tbr);
      const bitrate = plan.audio === 'copy' ? sourceBitrate : (output === 'mp3' ? 192 : 192);
      const sizeOk = !(sourceSize.bytes !== null && maxFileSizeBytes && sourceSize.bytes > maxFileSizeBytes);
      if (!sizeOk) limitations.push('That audio stream is larger than this server allows.');
      audioFormats.push({
        id,
        kind: 'audio',
        container: plan.container,
        extension: plan.extension,
        sourceContainer: containerOf(source),
        label: labelFor({
          quality: `${bitrate ?? 128} kbps`,
          container: plan.container,
          videoCodec: null,
          audioCodec: plan.audio === 'copy' ? sourceCodec : plan.audioTarget,
        }),
        qualityLabel: output === 'mp3' ? 'MP3' : 'M4A',
        resolution: { width: null, height: null, label: null },
        videoCodec: null,
        audioCodec: plan.audio === 'copy' ? sourceCodec : plan.audioTarget,
        fps: null,
        bitrateKbps: bitrate,
        fileSizeBytes: sourceSize.bytes,
        fileSizeIsEstimate: sourceSize.estimate || plan.audio === 'transcode',
        hasAudio: true,
        videoOnly: false,
        downloadable: sizeOk,
        requiresMux: false,
        audioTranscode: plan.audio === 'transcode',
        audioTarget: plan.audioTarget,
        streams: { video: null, audio: source.format_id },
        audioOutput: output,
        qualityRank: plan.audio === 'copy' ? (bitrate ?? 0) + 1 : (bitrate ?? 0),
        notes: plan.audio === 'transcode' ? ['Sound is converted on the server so the file plays everywhere.'] : [],
      });
    }
  }

  videoFormats.sort((a, b) => b.qualityRank - a.qualityRank);
  // Audio entries stay in configured container order (M4A first, then MP3).

  return { videoFormats, audioFormats, limitations: [...new Set(limitations)] };
}

/**
 * Picks the audio stream that reaches `container` with the least work: a stream already in a
 * compatible codec (AAC → M4A, MP3 → MP3) beats a higher-bitrate one that must be re-encoded.
 * @param {any[]} streams audio-only streams, best first
 * @param {string} container 'm4a' | 'mp3'
 */
function pickAudioStream(streams, container) {
  const preferred = container === 'mp3' ? ['mp3'] : ['aac', 'mp3'];
  const match = streams.find((stream) => preferred.includes(normalizeCodec(stream.acodec)));
  return match ?? streams[0] ?? null;
}

/**
 * Validates a client-supplied format id before it can reach a subprocess argument or a filesystem
 * path. Ids are re-resolved against a fresh catalogue by the job pipeline.
 */
export function parseFormatId(formatId) {
  if (typeof formatId !== 'string' || formatId.length > MAX_FORMAT_ID_LENGTH || !FORMAT_ID_PATTERN.test(formatId) || formatId.includes('..')) {
    throw new ValidationError('The selected format is not valid. Refresh the media and choose again.', { field: 'formatId' });
  }
  const [prefix, ...rest] = formatId.split(':');
  const selector = rest.join(':');
  if (!selector) throw new ValidationError('The selected format is not valid. Refresh the media and choose again.', { field: 'formatId' });
  return { platform: prefix, selector };
}

/**
 * Splits a provider selector into its stream ids and output hint.
 * `137+140` → `{ video: '137', audio: '140' }`, `140|mp3` → `{ audio: '140', output: 'mp3' }`.
 */
export function parseSelector(selector) {
  if (typeof selector !== 'string') throw new ValidationError('The selected format is not valid.', { field: 'formatId' });
  const [streamPart, outputHint = null] = selector.split('|');
  const [first, second] = streamPart.split('+');
  const assert = (value) => {
    if (value && !SELECTOR_PATTERN.test(value)) {
      throw new ValidationError('The selected format is not valid.', { field: 'formatId' });
    }
  };
  assert(first);
  assert(second);
  return {
    videoSelector: second ? first : first,
    audioSelector: second ?? null,
    merged: Boolean(second),
    output: outputHint === 'mp3' ? 'mp3' : outputHint === 'm4a' ? 'm4a' : null,
  };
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
    containers: [...new Set([...video, ...audio].map((format) => format.container))],
  };
}

export const formatConstants = { VIDEO_CONTAINERS, AUDIO_CONTAINERS, FORMAT_ID_PATTERN };
