import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  MediaUnavailableError,
  ProviderError,
  TimeoutError,
} from '../../utils/errors.js';

const PROGRESS_PREFIX = '__MEDIADOCK_PROGRESS__';

/**
 * Thin, well-audited wrapper around the external `yt-dlp` executable.
 *
 * This is deliberately an *optional* engine: MediaDock never ships or auto-downloads it, it is
 * off unless the operator sets ENABLE_YTDLP=true, and every call is audited (binary path, argv,
 * exit code, duration). Argument vectors are always arrays — never a shell string — so a
 * metadata-derived value can never be interpreted as a flag or a shell command.
 */
export class YtDlpService {
  /**
   * @param {{ binaryPath: string, enabled: boolean, ffmpegPath?: string|null, logger: any, timeoutMs?: number }} options
   */
  constructor({ binaryPath, enabled, ffmpegPath = null, logger, timeoutMs = 60_000 } = {}) {
    this.binaryPath = binaryPath;
    this.enabled = Boolean(enabled);
    this.ffmpegPath = ffmpegPath;
    this.logger = logger;
    this.timeoutMs = timeoutMs;
    this.probePromise = null;
    this.cachedStatus = { available: false, version: null, checked: false, reason: null };
  }

  /** Lazily probes the binary once; safe to call on every health check. */
  async status({ refresh = false } = {}) {
    if (!this.enabled) {
      return { available: false, version: null, checked: true, reason: 'Disabled by ENABLE_YTDLP=false', enabled: false };
    }
    if (this.cachedStatus.checked && !refresh) return this.cachedStatus;
    if (!this.probePromise || refresh) {
      this.probePromise = this.#probe();
    }
    this.cachedStatus = await this.probePromise;
    return this.cachedStatus;
  }

  async #probe() {
    try {
      const { stdout } = await this.#run(['--version'], { timeoutMs: 15_000 });
      const version = stdout.trim().split('\n')[0] || null;
      return { available: true, version, checked: true, reason: null, enabled: true };
    } catch (error) {
      this.logger?.warn?.('yt-dlp probe failed', { binaryPath: this.binaryPath, code: error.code, message: error.message });
      // Carry the actionable part of a launch failure into /api/health and `npm run doctor`.
      const reason = error?.details?.hint
        ?? (error?.code === 'ENOENT' ? 'yt-dlp executable not found on PATH' : error?.message ?? 'The media engine is unavailable.');
      return { available: false, version: null, checked: true, reason, enabled: true };
    }
  }

  /**
   * Runs the engine, retrying once from the process working directory when the OS refuses the
   * requested `cwd`. Windows in particular can reject a perfectly valid directory (permissions,
   * a path that is still being created, a synced folder), and the engine itself does not need it:
   * every path we hand it is absolute.
   */
  async #run(args, options = {}) {
    const binaryPath = assertSpawnableEngine(this.binaryPath);
    try {
      return await this.#spawnOnce(binaryPath, args, options);
    } catch (error) {
      const cwdRejected = error?.code === 'ENGINE_UNAVAILABLE'
        && options.cwd
        && ['ENOENT', 'EPERM', 'EINVAL', 'UNKNOWN', 'EACCES'].includes(error.details?.osCode);
      if (!cwdRejected) throw error;
      this.logger?.warn?.('media engine could not start in the job directory; retrying from the default directory', {
        osCode: error.details?.osCode,
      });
      return this.#spawnOnce(binaryPath, args, { ...options, cwd: undefined });
    }
  }

  async #spawnOnce(binaryPath, args, { timeoutMs = this.timeoutMs, signal, onStdoutLine, cwd } = {}) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(binaryPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        reject(engineStartFailure(error, binaryPath));
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (fn, payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(payload);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(reject, new TimeoutError('The media engine timed out.', {
          code: 'YTDLP_TIMEOUT',
          details: { timeoutMs },
        }));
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

      let buffered = '';
      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        stdout += text;
        if (stdout.length > 32 * 1024 * 1024) stdout = stdout.slice(-8 * 1024 * 1024);
        if (onStdoutLine) {
          buffered += text;
          const lines = buffered.split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) onStdoutLine(line);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        if (stderr.length > 64 * 1024) stderr = stderr.slice(-32 * 1024);
      });

      // A spawn failure (missing binary, permissions, an unsupported shim) is a server-side
      // condition, not a provider one: classify it instead of letting a raw OS error surface as
      // an anonymous internal failure.
      child.on('error', (error) => finish(reject, engineStartFailure(error, binaryPath)));
      child.on('close', (code) => {
        signal?.removeEventListener?.('abort', onAbort);
        this.logger?.debug?.('yt-dlp finished', {
          args: this.#redactArgs(args),
          code,
          durationMs: Date.now() - started,
        });
        if (code === 0) {
          finish(resolve, { stdout, stderr });
          return;
        }
        const reason = summarizeYtDlpError(stderr);
        finish(reject, new ProviderError(reason.message, {
          code: reason.code,
          details: { exitCode: code, stderr: stderr.slice(-800) },
          retryable: reason.retryable,
        }));
      });
    });
  }

  #redactArgs(args) {
    return args.map((arg) => (arg.startsWith('http') ? `${arg.slice(0, 24)}…` : arg));
  }

  #baseArgs() {
    const args = ['--no-warnings', '--no-playlist', '--no-color', '--socket-timeout', '20', '--retries', '2'];
    if (this.ffmpegPath) args.push('--ffmpeg-location', this.ffmpegPath);
    return args;
  }

  /**
   * Returns yt-dlp's metadata JSON for a media item. No download happens here.
   * @param {string} url
   */
  async dumpJson(url, { signal, timeoutMs } = {}) {
    const status = await this.status();
    if (!status.available) {
      throw new MediaUnavailableError(
        'Stream discovery is not available on this server because the media engine is disabled or missing.',
        { reason: status.reason },
      );
    }
    const args = [...this.#baseArgs(), '--dump-single-json', '--skip-download', '--no-progress', url];
    const { stdout } = await this.#run(args, { signal, timeoutMs: timeoutMs ?? Math.max(this.timeoutMs, 45_000) });
    try {
      return JSON.parse(stdout.trim().split('\n').filter(Boolean).pop() ?? '{}');
    } catch (error) {
      throw new ProviderError('The media engine returned an unreadable metadata payload.', {
        code: 'PROVIDER_MALFORMED_RESPONSE',
        cause: error,
      });
    }
  }

  /**
   * Downloads exactly one stream into `workDir` under `baseName`, returning the real file path.
   *
   * MediaDock merges streams itself (see `media-plan`) instead of letting yt-dlp do it, because the
   * merge is where codec/container compatibility is decided: yt-dlp will happily put Opus into MP4
   * or silently fall back to MKV, which is how the original pipeline produced unplayable files.
   *
   * @param {{ url: string, selector: string, workDir: string, baseName: string,
   *           onProgress?: (p: {percent: number|null, bytes: number|null}) => void,
   *           signal?: AbortSignal, timeoutMs?: number }} options
   */
  async downloadStream({ url, selector, workDir, baseName, onProgress, signal, timeoutMs }) {
    const status = await this.status();
    if (!status.available) {
      throw new MediaUnavailableError(
        'Downloading is not available on this server because the media engine is disabled or missing.',
        { reason: status.reason },
      );
    }
    const args = [
      ...this.#baseArgs(),
      '-f', selector,
      '--newline',
      '--progress',
      '--progress-template', `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`,
      '--no-part',
      '--no-continue',
      '-o', path.join(workDir, `${baseName}.%(ext)s`),
      url,
    ];

    await this.#run(args, {
      timeoutMs: timeoutMs ?? 10 * 60 * 1000,
      signal,
      cwd: workDir,
      onStdoutLine: (line) => {
        if (!onProgress || !line.includes(PROGRESS_PREFIX)) return;
        const [, downloaded, total, estimate] = line.split(/\s+/);
        const bytes = Number(downloaded) || null;
        const totalBytes = Number(total) || Number(estimate) || null;
        onProgress({ bytes, percent: bytes && totalBytes ? (bytes / totalBytes) * 100 : null });
      },
    });

    return findProducedFile(workDir, baseName);
  }

  /**
   * Downloads a specific format into `workDir`, returning the produced file path.
   * Progress is only ever reported from real bytes yt-dlp has written.
   *
   * @param {{ url: string, selector: string, workDir: string, mergeContainer?: string|null, onProgress?: (p: {percent: number|null, bytes: number|null}) => void, signal?: AbortSignal, timeoutMs?: number }} options
   */
  async download({ url, selector, workDir, mergeContainer = null, onProgress, signal, timeoutMs }) {
    const status = await this.status();
    if (!status.available) {
      throw new MediaUnavailableError(
        'Downloading is not available on this server because the media engine is disabled or missing.',
        { reason: status.reason },
      );
    }

    const outputTemplate = path.join(workDir, 'source.%(ext)s');
    const args = [
      ...this.#baseArgs(),
      '-f', selector,
      '--newline',
      '--progress',
      '--progress-template', `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`,
      '--no-part',
      '--no-continue',
      '-o', outputTemplate,
    ];
    if (mergeContainer) args.push('--merge-output-format', mergeContainer);
    args.push(url);

    await this.#run(args, {
      timeoutMs: timeoutMs ?? 10 * 60 * 1000,
      signal,
      cwd: workDir,
      onStdoutLine: (line) => {
        if (!onProgress || !line.includes(PROGRESS_PREFIX)) return;
        const [, downloaded, total, estimate] = line.split(/\s+/);
        const bytes = Number(downloaded) || null;
        const totalBytes = Number(total) || Number(estimate) || null;
        onProgress({
          bytes,
          percent: bytes && totalBytes ? (bytes / totalBytes) * 100 : null,
        });
      },
    });

    return findProducedFile(workDir, 'source');
  }
}

function findProducedFile(workDir, baseName) {
  const entries = fs.readdirSync(workDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith(`${baseName}.`) && !entry.name.endsWith('.part'))
    .map((entry) => path.join(workDir, entry.name));
  if (files.length === 0) {
    throw new ProviderError('The media engine reported success but produced no file.', {
      code: 'PROVIDER_NO_OUTPUT',
      retryable: false,
    });
  }
  return files[0];
}

/**
 * Rejects binary paths that cannot be executed safely.
 *
 * On Windows, `.cmd`/`.bat` wrappers can only be launched through a shell, and MediaDock never
 * builds shell command strings (a media-derived value must never be able to become a shell token).
 * The official `yt-dlp.exe` from pip/scoop or the standalone release works as-is.
 *
 * @param {string} binaryPath
 * @param {NodeJS.Platform} [platform]
 */
export function assertSpawnableEngine(binaryPath, platform = process.platform) {
  const value = String(binaryPath ?? '').trim();
  if (!value) {
    throw new ProviderError('The media engine is not configured on this server.', {
      code: 'ENGINE_NOT_CONFIGURED',
      details: { hint: 'Set YTDLP_PATH (or install yt-dlp on PATH) and ENABLE_YTDLP=true.' },
      retryable: false,
    });
  }
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(value)) {
    throw new ProviderError('The media engine is configured as a .cmd/.bat shim, which cannot be started safely.', {
      code: 'ENGINE_CONFIGURATION',
      details: {
        configuredPath: value,
        hint: 'Point YTDLP_PATH at yt-dlp.exe (pip or the standalone release) instead of a batch shim.',
      },
      retryable: false,
    });
  }
  return value;
}

/** Turns a Node spawn error into an honest, classified failure. */
export function engineStartFailure(error, binaryPath) {
  const osCode = error?.code ?? 'UNKNOWN';
  const hints = {
    ENOENT: 'The configured engine executable was not found. Check YTDLP_PATH or that yt-dlp is on PATH.',
    EACCES: 'The engine executable is not executable by this user.',
    EPERM: 'The operating system refused to start the engine process.',
    EINVAL: 'The configured engine path cannot be executed directly.',
    UNKNOWN: 'The operating system refused to start the engine process.',
  };
  return new ProviderError('The media engine could not be started on this server.', {
    code: 'ENGINE_UNAVAILABLE',
    details: { osCode, hint: hints[osCode] ?? hints.UNKNOWN },
    cause: error,
    retryable: false,
  });
}

/** Maps yt-dlp stderr into a stable, user-facing error taxonomy. */
export function summarizeYtDlpError(stderr) {
  const text = String(stderr ?? '');
  const table = [
    [/age[- ]restricted|confirm your age/i, 'This content is age-restricted and cannot be processed without authentication.', 'PROVIDER_RESTRICTED', false],
    [/members[- ]only|join this channel|premium members?/i, 'This content is restricted to channel members.', 'PROVIDER_RESTRICTED', false],
    [/private video|login required|sign in to confirm/i, 'This content is private or requires sign-in, which MediaDock does not bypass.', 'PROVIDER_PRIVATE', false],
    [/available in your country|geo.?restrict/i, 'This content is not available in the server\'s region.', 'PROVIDER_GEO_BLOCKED', false],
    [/video unavailable|does not exist|removed by the uploader|has been removed/i, 'This media is unavailable: it was removed or never existed.', 'PROVIDER_UNAVAILABLE', false],
    [/is a live stream|live event will begin/i, 'Live streams are not supported.', 'PROVIDER_LIVE_UNSUPPORTED', false],
    [/requested format is not available/i, 'The selected format is no longer offered for this media. Refresh and choose another format.', 'PROVIDER_FORMAT_UNAVAILABLE', false],
    [/drm|protected by drm/i, 'This content is DRM-protected and cannot be processed.', 'PROVIDER_DRM', false],
    [/unable to download webpage|failed to resolve|timed out/i, 'The platform could not be reached from the server. Please retry shortly.', 'PROVIDER_UNREACHABLE', true],
  ];
  for (const [pattern, message, code, retryable] of table) {
    if (pattern.test(text)) return { message, code, retryable };
  }
  return {
    message: 'The media engine could not complete this request.',
    code: 'PROVIDER_FAILURE',
    retryable: true,
  };
}
