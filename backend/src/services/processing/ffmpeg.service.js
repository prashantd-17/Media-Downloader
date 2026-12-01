import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  FfmpegFailedError,
  FfmpegUnavailableError,
  ProcessingError,
  TimeoutError,
} from '../../utils/errors.js';
import { clampPercent } from '../../utils/async.js';

const require = createRequire(import.meta.url);

function resolveBinary({ explicitPath, moduleName, fallbackName, logger }) {
  if (explicitPath && explicitPath.trim() !== '') return { path: explicitPath, source: 'env' };
  try {
    const mod = require(moduleName);
    const resolved = typeof mod === 'string' ? mod : mod?.path;
    if (resolved && fs.existsSync(resolved)) return { path: resolved, source: `npm:${moduleName}` };
  } catch {
    // Optional dependency not installed — fall through to PATH.
  }
  logger?.debug?.('falling back to PATH for media binary', { binary: fallbackName });
  return { path: fallbackName, source: 'PATH' };
}

/**
 * FFmpeg/FFprobe wrapper.
 *
 * Every invocation: fixed argv array (no shell), captured stdout/stderr, hard timeout, and a
 * structured error when it fails. Progress is taken from `-progress pipe:1` only — there is no
 * synthetic percentage anywhere in this file.
 */
export class FfmpegService {
  constructor({ config, logger }) {
    this.logger = logger;
    this.config = config;
    const ffmpeg = resolveBinary({
      explicitPath: config.FFMPEG_PATH,
      moduleName: '@ffmpeg-installer/ffmpeg',
      fallbackName: 'ffmpeg',
      logger,
    });
    const ffprobe = resolveBinary({
      explicitPath: config.FFPROBE_PATH,
      moduleName: '@ffprobe-installer/ffprobe',
      fallbackName: 'ffprobe',
      logger,
    });
    this.ffmpegPath = ffmpeg.path;
    this.ffprobePath = ffprobe.path;
    this.pathSources = { ffmpeg: ffmpeg.source, ffprobe: ffprobe.source };
    this.availability = { ffmpeg: { available: false, version: null, reason: 'not checked' }, ffprobe: { available: false, version: null, reason: 'not checked' }, checkedAt: null };
    this.threads = config.FFMPEG_THREADS;
  }

  /** Startup health check: proves both binaries exist and can start. */
  async checkAvailability({ refresh = false } = {}) {
    if (this.availability.checkedAt && !refresh) return this.availability;
    const ffmpeg = await this.#probeBinary(this.ffmpegPath, ['-hide_banner', '-version']);
    const ffprobe = await this.#probeBinary(this.ffprobePath, ['-hide_banner', '-version']);
    this.availability = {
      ffmpeg: { ...ffmpeg, path: this.ffmpegPath, source: this.pathSources.ffmpeg },
      ffprobe: { ...ffprobe, path: this.ffprobePath, source: this.pathSources.ffprobe },
      checkedAt: new Date().toISOString(),
    };
    if (!ffmpeg.available || !ffprobe.available) {
      this.logger?.warn?.('media tooling unavailable', {
        ffmpeg: ffmpeg.reason,
        ffprobe: ffprobe.reason,
        hints: 'Install ffmpeg/ffprobe, or set FFMPEG_PATH/FFPROBE_PATH.',
      });
    } else {
      this.logger?.info?.('media tooling ready', {
        ffmpeg: ffmpeg.version,
        ffprobe: ffprobe.version,
        ffmpegPath: this.ffmpegPath,
      });
    }
    return this.availability;
  }

  async isReady() {
    const availability = await this.checkAvailability();
    return availability.ffmpeg.available && availability.ffprobe.available;
  }

  async #probeBinary(binaryPath, args) {
    try {
      const { stdout, stderr } = await this.#spawnBinary(binaryPath, args, 10_000);
      const version = `${stdout}\n${stderr}`.split('\n')[0].trim() || null;
      return { available: true, version, reason: null };
    } catch (error) {
      return { available: false, version: null, reason: error.code === 'ENOENT' ? 'binary not found' : error.message };
    }
  }

  #spawnBinary(binaryPath, args, timeoutMs, { onStdoutLine, signal } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        reject(error);
        return;
      }
      let stdout = '';
      let stderr = '';
      let buffered = '';
      let settled = false;
      const finish = (fn, payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        fn(payload);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(reject, new TimeoutError('The media processor timed out.', { code: 'FFMPEG_TIMEOUT', details: { timeoutMs } }));
      }, timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        child.kill('SIGKILL');
        const error = new Error('Cancelled');
        error.name = 'AbortError';
        finish(reject, signal?.reason ?? error);
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        stdout += text;
        if (onStdoutLine) {
          buffered += text;
          const lines = buffered.split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) onStdoutLine(line);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        if (stderr.length > 128 * 1024) stderr = stderr.slice(-64 * 1024);
      });
      child.on('error', (error) => finish(reject, error));
      child.on('close', (code) => finish(resolve, { code, stdout, stderr }));
    });
  }

  /** FFprobe a media file into a normalized, codec-agnostic shape. */
  async probe(filePath) {
    if (!fs.existsSync(filePath)) {
      throw new ProcessingError('The media file to analyse does not exist.', {
        code: 'PROBE_MISSING_FILE',
        details: { file: path.basename(filePath) },
      });
    }
    const args = [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,bit_rate,channels,sample_rate,duration:format=duration,format_name,size,bit_rate',
      filePath,
    ];
    const { code, stdout, stderr } = await this.#spawnBinary(this.ffprobePath, args, 30_000);
    if (code !== 0) {
      throw new FfmpegFailedError('FFprobe could not read this media file.', {
        tool: 'ffprobe',
        exitCode: code,
        stderr: stderr.slice(-600),
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch (error) {
      throw new FfmpegFailedError('FFprobe returned unreadable output.', { stderr: stderr.slice(-400), cause: error?.message });
    }
    return normalizeProbe(parsed, filePath);
  }

  /**
   * Runs ffmpeg with real progress reporting.
   * @param {string[]} args
   * @param {{ timeoutMs?: number, signal?: AbortSignal, expectedDurationSec?: number|null, onProgress?: (p: {percent:number|null, stage:string}) => void, stage?: string }} [options]
   */
  async run(args, { timeoutMs = 10 * 60 * 1000, signal, expectedDurationSec = null, onProgress, stage = 'processing' } = {}) {
    const availability = await this.checkAvailability();
    if (!availability.ffmpeg.available) {
      throw new FfmpegUnavailableError('FFmpeg is not available on this server, so media cannot be processed.');
    }

    let lastPercent = -1;
    const { code, stdout, stderr } = await this.#spawnBinary(
      this.ffmpegPath,
      ['-hide_banner', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', '-y', ...args],
      timeoutMs,
      {
        signal,
        onStdoutLine: (line) => {
          if (!onProgress) return;
          const match = line.match(/^out_time_ms=(\d+)/);
          if (!match) return;
          const outputSeconds = Number(match[1]) / 1_000_000;
          if (!expectedDurationSec || expectedDurationSec <= 0) return;
          const percent = clampPercent((outputSeconds / expectedDurationSec) * 100);
          if (percent !== null && percent - lastPercent >= 1) {
            lastPercent = percent;
            onProgress({ percent, stage });
          }
        },
      },
    );
    if (code !== 0) {
      throw new FfmpegFailedError('FFmpeg could not process this media.', {
        tool: 'ffmpeg',
        exitCode: code,
        stderr: stderr.slice(-800),
      });
    }
    return { stdout, stderr };
  }

  /** Stream-copy remux into a chosen container (fast, lossless, no quality change). */
  async remux({ input, output, container = 'mp4', expectedDurationSec, onProgress, signal }) {
    const args = ['-i', input, '-map', '0', '-c', 'copy'];
    if (container === 'mp4' || container === 'mov') args.push('-movflags', '+faststart');
    args.push(output);
    await this.run(args, { expectedDurationSec, onProgress, signal, stage: 'processing' });
    return output;
  }

  /** Muxes a separate video stream and audio stream losslessly. Sync is preserved by stream copy. */
  async mux({ video, audio, output, container = 'mp4', expectedDurationSec, onProgress, signal }) {
    const args = [
      '-i', video,
      '-i', audio,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c', 'copy',
      '-fflags', '+genpts',
    ];
    if (container === 'mp4' || container === 'mov') args.push('-movflags', '+faststart');
    args.push(output);
    await this.run(args, { expectedDurationSec, onProgress, signal, stage: 'merging' });
    return output;
  }

  /** Produces an audio-only artifact. Copies AAC when possible, transcodes otherwise. */
  async extractAudio({ input, output, sourceAudioCodec = null, expectedDurationSec, onProgress, signal }) {
    const canCopy = ['aac', 'mp3', 'opus'].includes(String(sourceAudioCodec ?? '').toLowerCase()) && output.endsWith('.m4a');
    const args = ['-i', input, '-vn', '-sn', '-dn'];
    if (canCopy) {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
    }
    if (output.endsWith('.m4a') || output.endsWith('.mp4')) args.push('-movflags', '+faststart');
    args.push(output);
    await this.run(args, { expectedDurationSec, onProgress, signal, stage: 'processing' });
    return output;
  }

  /**
   * Verifies a produced artifact before it is ever offered for download.
   * Fails loudly when the file is missing, empty, unreadable, silent, or shorter than expected.
   *
   * @param {string} filePath
   * @param {{ expectVideo?: boolean, expectAudio?: boolean, expectedDurationSec?: number|null, minDurationRatio?: number }} expectations
   */
  async verify(filePath, { expectVideo = true, expectAudio = true, expectedDurationSec = null, minDurationRatio = 0.9 } = {}) {
    if (!fs.existsSync(filePath)) {
      throw new ProcessingError('The processed media file is missing.', { code: 'VERIFY_MISSING_FILE' });
    }
    const stat = await fs.promises.stat(filePath);
    if (stat.size === 0) {
      throw new ProcessingError('The processed media file is empty.', { code: 'VERIFY_EMPTY_FILE' });
    }

    const probe = await this.probe(filePath);
    const checks = {
      fileExists: true,
      sizeBytes: stat.size,
      nonZeroSize: stat.size > 0,
      container: probe.container,
      durationSec: probe.durationSec,
      hasVideo: Boolean(probe.video),
      hasAudio: Boolean(probe.audio),
    };

    if (expectVideo && !probe.video) {
      throw new ProcessingError('Verification failed: the output has no video stream.', {
        code: 'VERIFY_NO_VIDEO',
        details: checks,
      });
    }
    if (expectAudio && !probe.audio) {
      throw new ProcessingError('Verification failed: the output has no audio stream, so it would play silently.', {
        code: 'VERIFY_NO_AUDIO',
        details: checks,
      });
    }
    if (expectedDurationSec && probe.durationSec) {
      const ratio = probe.durationSec / expectedDurationSec;
      if (ratio < minDurationRatio) {
        throw new ProcessingError('Verification failed: the output is significantly shorter than the source.', {
          code: 'VERIFY_TRUNCATED',
          details: { ...checks, expectedDurationSec, ratio: Number(ratio.toFixed(3)) },
        });
      }
    }
    return { ...checks, path: filePath, verifiedAt: new Date().toISOString() };
  }
}

/** Normalizes raw ffprobe JSON. */
export function normalizeProbe(raw, filePath = null) {
  const streams = Array.isArray(raw?.streams) ? raw.streams : [];
  const videoStream = streams.find((stream) => stream.codec_type === 'video');
  const audioStream = streams.find((stream) => stream.codec_type === 'audio');
  const format = raw?.format ?? {};

  const parseRational = (value) => {
    if (typeof value !== 'string' || !value.includes('/')) return null;
    const [num, den] = value.split('/').map(Number);
    if (!num || !den) return null;
    const fps = num / den;
    return Number.isFinite(fps) && fps > 0 ? Math.round(fps * 100) / 100 : null;
  };

  const durationSec = Number(format.duration) || Number(videoStream?.duration) || Number(audioStream?.duration) || null;

  const extension = path.extname(filePath ?? '').toLowerCase().replace('.', '');
  const containerFromExtension = ['mp4', 'm4a', 'webm', 'mkv', 'mp3', 'mov', 'ogg', 'opus', 'wav', 'aac'].includes(extension)
    ? extension
    : null;

  return {
    filePath,
    container: containerFromExtension ?? (String(format.format_name ?? '').split(',')[0] || null),
    formatName: format.format_name ?? null,
    durationSec: durationSec ? Math.round(durationSec * 100) / 100 : null,
    sizeBytes: Number(format.size) || (filePath ? safeSize(filePath) : null),
    bitrateKbps: Number(format.bit_rate) ? Math.round(Number(format.bit_rate) / 1000) : null,
    video: videoStream
      ? {
        codec: videoStream.codec_name ?? null,
        width: videoStream.width ?? null,
        height: videoStream.height ?? null,
        fps: parseRational(videoStream.avg_frame_rate) ?? parseRational(videoStream.r_frame_rate),
        bitrateKbps: Number(videoStream.bit_rate) ? Math.round(Number(videoStream.bit_rate) / 1000) : null,
      }
      : null,
    audio: audioStream
      ? {
        codec: audioStream.codec_name ?? null,
        channels: audioStream.channels ?? null,
        sampleRate: Number(audioStream.sample_rate) || null,
        bitrateKbps: Number(audioStream.bit_rate) ? Math.round(Number(audioStream.bit_rate) / 1000) : null,
      }
      : null,
    streams: streams.map((stream) => ({
      index: stream.index,
      type: stream.codec_type,
      codec: stream.codec_name ?? null,
    })),
  };
}

function safeSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}
