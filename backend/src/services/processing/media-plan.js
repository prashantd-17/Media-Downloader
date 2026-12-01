/**
 * Media plan: the single place that decides *how* a video/audio pair becomes a playable file.
 *
 * The original pipeline copied whatever yt-dlp produced into MP4 (`-c copy`), which fails for
 * every non-MP4 audio codec — most commonly Opus, which YouTube serves by default and which MP4
 * only accepts behind an experimental flag. Appending `-strict -2` would hide the problem and
 * produce a file many players cannot open, so instead this module reasons about codecs:
 *
 *   - video is always stream-copied (never re-encoded),
 *   - audio is copied when the target container supports it, transcoded to the container's native
 *     audio codec otherwise (Opus → AAC for MP4, AAC → Opus for WebM),
 *   - the output container is chosen so that the video stream is legal in it (H.264 → MP4,
 *     VP9/AV1 → WebM), unless the caller's preference is already compatible,
 *   - fast-start is applied to MP4 so playback can begin before the file is fully downloaded.
 *
 * Everything here is pure and synchronous so it can be unit-tested without spawning anything.
 */

/** Canonical codec families we reason about. */
const VIDEO_FAMILIES = new Set(['h264', 'h265', 'vp8', 'vp9', 'av1', 'mpeg4']);
const AUDIO_FAMILIES = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm']);

export const CONTAINER_SUPPORT = {
  mp4: { video: ['h264', 'h265', 'mpeg4'], audio: ['aac', 'mp3'], nativeAudio: 'aac' },
  webm: { video: ['vp8', 'vp9', 'av1'], audio: ['opus', 'vorbis'], nativeAudio: 'opus' },
  m4a: { video: [], audio: ['aac'], nativeAudio: 'aac' },
  mp3: { video: [], audio: ['mp3'], nativeAudio: 'mp3' },
  opus: { video: [], audio: ['opus'], nativeAudio: 'opus' },
};

const CONTAINER_PREFERENCE = ['mp4', 'webm', 'm4a', 'mp3', 'opus'];

const AUDIO_ENCODER_BY_TARGET = {
  aac: { codec: 'aac', args: ['-c:a', 'aac', '-b:a', '192k', '-ac', '2'] },
  opus: { codec: 'libopus', args: ['-c:a', 'libopus', '-b:a', '128k', '-ac', '2'] },
  mp3: { codec: 'libmp3lame', args: ['-c:a', 'libmp3lame', '-b:a', '192k', '-ac', '2'] },
  vorbis: { codec: 'libvorbis', args: ['-c:a', 'libvorbis', '-q:a', '4'] },
};

/** `avc1.640028` → `h264`, `mp4a.40.2` → `aac`, `opus` → `opus`, `none` → null. */
export function normalizeCodec(value) {
  if (!value) return null;
  const base = String(value).split('.')[0].trim().toLowerCase();
  if (!base || base === 'none' || base === 'unknown' || base === 'null') return null;
  const aliases = {
    avc1: 'h264',
    h264: 'h264',
    hev1: 'h265',
    hvc1: 'h265',
    h265: 'h265',
    hevc: 'h265',
    vp08: 'vp8',
    vp8: 'vp8',
    vp09: 'vp9',
    vp9: 'vp9',
    av01: 'av1',
    av1: 'av1',
    mp4a: 'aac',
    aac: 'aac',
    opus: 'opus',
    libopus: 'opus',
    vorbis: 'vorbis',
    mp3: 'mp3',
    mp4a_mp3: 'mp3',
    flac: 'flac',
    pcm_s16le: 'pcm',
  };
  return aliases[base] ?? (VIDEO_FAMILIES.has(base) || AUDIO_FAMILIES.has(base) ? base : base);
}

export function isVideoCodec(codec) {
  return VIDEO_FAMILIES.has(normalizeCodec(codec));
}

export function isAudioCodec(codec) {
  return AUDIO_FAMILIES.has(normalizeCodec(codec));
}

/** Containers that can legally hold this video codec, best first. */
export function containersForVideo(videoCodec) {
  const family = normalizeCodec(videoCodec);
  return CONTAINER_PREFERENCE.filter((container) => CONTAINER_SUPPORT[container].video.includes(family));
}

/**
 * Decides the output container, plus whether video/audio are copied or transcoded.
 *
 * @param {{ videoCodec?: string|null, audioCodec?: string|null, requestedContainer?: string|null,
 *           hasVideo?: boolean, hasAudio?: boolean }} input
 * @returns {{ container: string, extension: string, video: 'copy'|'transcode'|'none',
 *             audio: 'copy'|'transcode'|'none', audioTarget: string|null,
 *             faststart: boolean, reasons: string[] }}
 */
export function buildPlan({ videoCodec = null, audioCodec = null, requestedContainer = null, hasVideo = true, hasAudio = true } = {}) {
  const video = normalizeCodec(videoCodec);
  const audio = normalizeCodec(audioCodec);
  const reasons = [];

  if (!hasVideo) {
    const container = chooseAudioContainer({ audioCodec: audio, requestedContainer });
    const canCopy = CONTAINER_SUPPORT[container].audio.includes(audio);
    if (!canCopy) reasons.push(`Source audio (${audio ?? 'unknown'}) is not supported in ${container.toUpperCase()}; converting audio.`);
    return {
      container,
      extension: container,
      video: 'none',
      audio: canCopy ? 'copy' : 'transcode',
      audioTarget: canCopy ? null : CONTAINER_SUPPORT[container].nativeAudio,
      faststart: container === 'mp4' || container === 'm4a',
      reasons,
    };
  }

  const requested = requestedContainer && CONTAINER_SUPPORT[requestedContainer] ? requestedContainer : null;
  const videoContainers = containersForVideo(video);
  let container;

  if (requested && (videoContainers.includes(requested) || isContainerForVideo(requested, video))) {
    container = requested;
  } else if (requested && !videoCapable(requested)) {
    // Requested an audio container for a video job: ignore it rather than producing a silent file.
    container = videoContainers[0] ?? 'mp4';
  } else if (requested) {
    // Requested container cannot hold this video codec (e.g. VP9 in MP4): prefer lossless video.
    const audioCompatible = CONTAINER_SUPPORT[requested]?.audio.includes(audio);
    container = audioCompatible && videoCapable(requested) ? requested : (videoContainers[0] ?? requested);
    if (container !== requested) {
      reasons.push(`Video codec ${video ?? 'unknown'} is not supported in ${requested.toUpperCase()}; using ${container.toUpperCase()} to avoid re-encoding video.`);
    }
  } else {
    container = videoContainers[0] ?? 'mp4';
  }

  if (!hasAudio) {
    return { container, extension: container, video: 'copy', audio: 'none', audioTarget: null, faststart: container === 'mp4', reasons };
  }

  const audioSupported = CONTAINER_SUPPORT[container]?.audio.includes(audio) ?? false;
  if (!audioSupported) {
    reasons.push(`Audio codec ${audio ?? 'unknown'} cannot be stored in ${container.toUpperCase()}; converting audio to ${CONTAINER_SUPPORT[container].nativeAudio.toUpperCase()}.`);
  }

  return {
    container,
    extension: container,
    video: 'copy',
    audio: audioSupported ? 'copy' : 'transcode',
    audioTarget: audioSupported ? null : CONTAINER_SUPPORT[container].nativeAudio,
    faststart: container === 'mp4',
    reasons,
  };
}

function videoCapable(container) {
  return (CONTAINER_SUPPORT[container]?.video.length ?? 0) > 0;
}

function isContainerForVideo(container, video) {
  return CONTAINER_SUPPORT[container].video.includes(video);
}

function chooseAudioContainer({ audioCodec, requestedContainer }) {
  const requested = requestedContainer && CONTAINER_SUPPORT[requestedContainer] ? requestedContainer : null;
  if (requested && !videoCapable(requested)) {
    if (CONTAINER_SUPPORT[requested].audio.includes(audioCodec)) return requested;
    // Requested a container the source cannot fill losslessly, but it is still a valid audio
    // container (e.g. mp3): transcode rather than silently switching formats on the user.
    return requested;
  }
  if (audioCodec === 'aac' || audioCodec === 'mp3') return 'm4a';
  if (audioCodec === 'opus' || audioCodec === 'vorbis') return 'opus';
  return 'm4a';
}

/** FFmpeg arguments that merge a separate video and audio file into one playable output. */
export function buildMergeArgs({ videoPath, audioPath, outputPath, plan }) {
  const args = ['-i', videoPath, '-i', audioPath, '-map', '0:v:0'];

  if (plan.audio !== 'none') args.push('-map', '1:a:0');
  args.push('-c:v', 'copy', '-sn', '-dn');

  if (plan.audio === 'copy') args.push('-c:a', 'copy');
  else if (plan.audio === 'transcode') args.push(...encoderArgs(plan.audioTarget));

  args.push('-fflags', '+genpts', '-avoid_negative_ts', 'make_zero');
  if (plan.faststart) args.push('-movflags', '+faststart');
  args.push(outputPath);
  return args;
}

/** FFmpeg arguments that re-container (and, when required, re-encode audio of) a single file. */
export function buildRemuxArgs({ inputPath, outputPath, plan }) {
  const args = ['-i', inputPath];
  if (plan.video !== 'none') args.push('-map', '0:v:0');
  if (plan.audio !== 'none') args.push('-map', '0:a:0?');
  args.push('-sn', '-dn');

  if (plan.video === 'copy') args.push('-c:v', 'copy');
  if (plan.audio === 'copy') args.push('-c:a', 'copy');
  else if (plan.audio === 'transcode') args.push(...encoderArgs(plan.audioTarget));

  if (plan.video === 'none') args.push('-vn');
  args.push('-fflags', '+genpts');
  if (plan.faststart) args.push('-movflags', '+faststart');
  args.push(outputPath);
  return args;
}

/** FFmpeg arguments for an audio-only deliverable. */
export function buildAudioArgs({ inputPath, outputPath, plan }) {
  const args = ['-i', inputPath, '-map', '0:a:0', '-vn', '-sn', '-dn'];
  if (plan.audio === 'copy') args.push('-c:a', 'copy');
  else args.push(...encoderArgs(plan.audioTarget));
  if (plan.faststart) args.push('-movflags', '+faststart');
  args.push(outputPath);
  return args;
}

function encoderArgs(target) {
  const encoder = AUDIO_ENCODER_BY_TARGET[target ?? 'aac'] ?? AUDIO_ENCODER_BY_TARGET.aac;
  return [...encoder.args];
}

/** Human-readable plan summary for structured logs. */
export function describePlan(plan) {
  return {
    container: plan.container,
    video: plan.video,
    audio: plan.audio,
    audioTarget: plan.audioTarget,
    faststart: plan.faststart,
  };
}
