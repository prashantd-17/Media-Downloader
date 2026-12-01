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
 * JavaScript runtimes handed to yt-dlp through `--js-runtimes`.
 *
 * Modern yt-dlp solves YouTube's player (`nsig` / `n`) challenges in JavaScript and only enables
 * `deno` by default. No portable deployment guarantee exists for deno, but Node ships with every
 * environment MediaDock runs in (it *is* the API process), so Node is the runtime we enable.
 * Without one, yt-dlp silently degrades to a single "JS-less" player client and can return no
 * formats at all — see docs/DEPLOYMENT.md.
 */
export const DEFAULT_JS_RUNTIMES = ['node'];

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
   * @param {{ binaryPath: string, enabled: boolean, ffmpegPath?: string|null, jsRuntimes?: string[],
   *           logger: any, timeoutMs?: number }} options
   */
  constructor({ binaryPath, enabled, ffmpegPath = null, jsRuntimes = DEFAULT_JS_RUNTIMES, logger, timeoutMs = 60_000 } = {}) {
    this.binaryPath = binaryPath;
    this.enabled = Boolean(enabled);
    this.ffmpegPath = ffmpegPath;
    this.jsRuntimes = normalizeJsRuntimes(jsRuntimes);
    this.logger = logger;
    this.timeoutMs = timeoutMs;
    this.probePromise = null;
    this.runtimeProbePromise = null;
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

  /**
   * Checks that each configured JavaScript runtime can actually be executed.
   *
   * yt-dlp resolves runtimes from PATH at runtime and degrades silently when none is found, so a
   * deployment that *looks* healthy can still be unable to solve YouTube's player challenges.
   * This probe turns that into an explicit, loggable fact (and is what `npm run doctor` reports).
   *
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<Array<{ name: string, available: boolean, version: string|null, reason?: string }>>}
   */
  async probeJsRuntimes({ force = false } = {}) {
    if (this.jsRuntimes.length === 0) return [];
    if (this.runtimeProbePromise && !force) return this.runtimeProbePromise;
    this.runtimeProbePromise = Promise.all(
      this.jsRuntimes.map(async (name) => {
        try {
          const { stdout } = await this.#spawnOnce(name, ['--version'], { timeoutMs: 10_000, quiet: true });
          return { name, available: true, version: stdout.trim().split('\n')[0] || null };
        } catch (error) {
          return { name, available: false, version: null, reason: error?.message ?? 'not available' };
        }
      }),
    );
    return this.runtimeProbePromise;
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

  async #spawnOnce(binaryPath, args, { timeoutMs = this.timeoutMs, signal, onStdoutLine, cwd, quiet = false } = {}) {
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
        const diagnostics = buildEngineDiagnostics({
          binaryPath,
          args: this.#redactArgs(args),
          jsRuntimes: this.jsRuntimes,
          exitCode: null,
          signal: 'SIGKILL',
          timedOut: true,
          durationMs: Date.now() - started,
          stderr,
        });
        this.logger?.warn?.('yt-dlp timed out', diagnostics);
        const error = new TimeoutError('The media engine timed out.', {
          code: 'YTDLP_TIMEOUT',
          details: { timeoutMs },
        });
        error.diagnostics = diagnostics;
        finish(reject, error);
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
      child.on('close', (code, signalName) => {
        signal?.removeEventListener?.('abort', onAbort);
        // The call has already settled (timed out or cancelled): this close is the *consequence*,
        // and reporting it again would describe a kill as an engine failure.
        if (settled) return;
        const durationMs = Date.now() - started;
        if (!quiet) {
          this.logger?.debug?.('engine process finished', {
            args: this.#redactArgs(args),
            code,
            durationMs,
          });
        }
        if (code === 0) {
          finish(resolve, { stdout, stderr });
          return;
        }

        // Node reports a spawn failure as a negative errno on `close` when `error` has not settled
        // the call first. Classify it as a launch failure so the caller's cwd-retry and the
        // operator's diagnostics see "could not start", not an anonymous engine failure.
        const osCode = negativeErrnoToCode(code);
        if (osCode) {
          if (!quiet) {
            this.logger?.warn?.('media engine could not be started', { binaryPath, osCode, args: this.#redactArgs(args) });
          }
          finish(reject, engineStartFailure({ code: osCode }, binaryPath));
          return;
        }

        // A non-zero exit is the only moment the real reason for a failed discovery exists. Keep it
        // in the logs (never in the HTTP response): without it a production failure is
        // indistinguishable from any other and cannot be diagnosed after the fact.
        const reason = summarizeYtDlpError(stderr);
        const diagnostics = buildEngineDiagnostics({
          binaryPath,
          args: this.#redactArgs(args),
          jsRuntimes: this.jsRuntimes,
          exitCode: code,
          signal: signalName,
          timedOut: false,
          durationMs,
          stderr,
          classification: reason,
        });
        if (!quiet) this.logger?.warn?.('yt-dlp exited non-zero', diagnostics);

        const error = new ProviderError(reason.message, {
          code: reason.code,
          // Only a non-sensitive, stable field is exposed to clients; stderr stays internal.
          details: { exitCode: code ?? null, engine: 'yt-dlp' },
          retryable: reason.retryable,
        });
        error.diagnostics = diagnostics;
        finish(reject, error);
      });
    });
  }

  #redactArgs(args) {
    return args.map((arg) => (arg.startsWith('http') ? `${arg.slice(0, 24)}…` : arg));
  }

  /**
   * Base argv shared by every engine call.
   *
   * `--js-runtimes` is not optional in practice: without a JavaScript runtime yt-dlp cannot solve
   * YouTube's player challenges and falls back to a JS-less client that frequently exposes no
   * formats at all. `--no-warnings` used to be here and actively hid the "no supported JavaScript
   * runtime" warning that explains exactly that failure, so warnings are now captured instead of
   * suppressed — stderr is logged, never returned to clients.
   */
  #baseArgs() {
    const args = ['--no-playlist', '--no-color', '--socket-timeout', '20', '--retries', '2'];
    for (const runtime of this.jsRuntimes) args.push('--js-runtimes', runtime);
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

/**
 * Maps the negative errno value Node reports for a failed spawn onto the name a human (and the
 * retry logic) can act on. Returns null for ordinary exit codes.
 * @param {number|null|undefined} code
 */
export function negativeErrnoToCode(code) {
  if (typeof code !== 'number' || code >= 0) return null;
  return ({ '-1': 'EPERM', '-2': 'ENOENT', '-13': 'EACCES', '-22': 'EINVAL' })[String(code)] ?? 'UNKNOWN';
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

/**
 * Maps yt-dlp stderr into a stable, user-facing error taxonomy.
 *
 * The table is ordered most-specific first. Messages are what a *user* is allowed to see; `hint`
 * is operator guidance that is only ever logged (see `buildEngineDiagnostics`).
 */
const JS_RUNTIME_FAILURE = [
  /no supported javascript runtime|javascript runtime could be found|--js-runtimes/i,
  'The server\'s media engine cannot decode this platform\'s player right now, so stream details are unavailable. This is a server configuration issue, not a problem with your link.',
  'PROVIDER_JS_RUNTIME',
  false,
  'Ensure a JavaScript runtime is installed and enabled (YTDLP_JS_RUNTIMES, default "node").',
];

export function summarizeYtDlpError(stderr) {
  const text = String(stderr ?? '');
  const table = [
    JS_RUNTIME_FAILURE,
    [
      /n challenge solving failed|signature solving failed|nsig|unable to extract (?:nsig|sig)|failed to extract signature/i,
      'The server could not decode this platform\'s player signature, so stream details are unavailable. Please retry; if it persists the media engine needs attention.',
      'PROVIDER_PLAYER_CHALLENGE',
      true,
      'Player signature solving failed — check that the configured JS runtime is reachable from the API process.',
    ],
    [
      /no video formats found|no formats found|only images are available/i,
      'This media has no downloadable streams available to the server right now.',
      'PROVIDER_NO_FORMATS',
      true,
      'The extractor resolved no streams: usually player challenges, an outdated yt-dlp, or a datacenter IP being throttled.',
    ],
    [
      /http error 429|too many requests|rate.?limited by youtube|rate.?limit/i,
      'The platform is temporarily rate-limiting this server. Please retry in a few minutes.',
      'PROVIDER_RATE_LIMITED',
      true,
      'Rate limited by the platform (HTTP 429). Back off and retry later.',
    ],
    [
      /http error 403|forbidden/i,
      'The platform refused this request from the server. Please retry shortly.',
      'PROVIDER_FORBIDDEN',
      true,
      'HTTP 403: the platform rejected the request (expired player, IP reputation, or a stale extractor).',
    ],
    [
      /this content isn't available, try again later|this content is not available, try again later/i,
      'The platform is temporarily unable to serve this content to the server. Please retry later.',
      'PROVIDER_RATE_LIMITED',
      true,
      'YouTube reported a temporary session rate limit for this content.',
    ],
    [
      /age[- ]restricted|confirm your age/i,
      'This content is age-restricted and cannot be processed without authentication.',
      'PROVIDER_RESTRICTED',
      false,
    ],
    [
      /members[- ]only|join this channel|premium members?/i,
      'This content is restricted to channel members.',
      'PROVIDER_RESTRICTED',
      false,
    ],
    [
      /sign in to confirm you.?re not a bot|not a bot|private video|login required|sign in to confirm|use --cookies/i,
      'This content is private or requires sign-in, which MediaDock does not bypass.',
      'PROVIDER_PRIVATE',
      false,
      'The platform is asking for authenticated cookies or a bot check; MediaDock intentionally does not bypass either.',
    ],
    [
      /available in your country|geo.?restrict|has not made this video available/i,
      'This content is not available in the server\'s region.',
      'PROVIDER_GEO_BLOCKED',
      false,
    ],
    [
      /video unavailable|does not exist|removed by the uploader|has been removed/i,
      'This media is unavailable: it was removed or never existed.',
      'PROVIDER_UNAVAILABLE',
      false,
    ],
    [
      /is a live stream|live event will begin/i,
      'Live streams are not supported.',
      'PROVIDER_LIVE_UNSUPPORTED',
      false,
    ],
    [
      /requested format is not available/i,
      'The selected format is no longer offered for this media. Refresh and choose another format.',
      'PROVIDER_FORMAT_UNAVAILABLE',
      false,
    ],
    [/drm|protected by drm/i, 'This content is DRM-protected and cannot be processed.', 'PROVIDER_DRM', false],
    [
      /ffmpeg (?:is )?not (?:found|installed)|ffprobe (?:is )?not (?:found|installed)|ffmpeg-location/i,
      'Media processing tools are unavailable on this server right now.',
      'FFMPEG_UNAVAILABLE',
      false,
      'FFmpeg/FFprobe are missing or were rejected by the engine; check FFMPEG_PATH and the bundled binaries.',
    ],
    [
      /unsupported url/i,
      'That link is not supported by the media engine.',
      'PROVIDER_UNSUPPORTED_URL',
      false,
    ],
    [
      /unable to download webpage|unable to download api page|failed to resolve|timed out|temporary failure in name resolution|connection reset|connection refused|network is unreachable|ssl/i,
      'The platform could not be reached from the server. Please retry shortly.',
      'PROVIDER_UNREACHABLE',
      true,
      'Network egress from the API process to the platform failed.',
    ],
    [
      /no space left on device/i,
      'The server ran out of temporary storage while accessing this media.',
      'STORAGE_UNAVAILABLE',
      false,
    ],
  ];
  // yt-dlp writes warnings and then the terminal `ERROR:` line. Warnings must never outrank the
  // actual failure (a "no JavaScript runtime" warning can accompany a private-video error), so the
  // ERROR line is matched first and only then the full output.
  const errorLine = text.split('\n').reverse().find((line) => /^\s*ERROR:/i.test(line)) ?? '';
  let matched = null;
  for (const scope of [errorLine, text]) {
    if (!scope) continue;
    for (const entry of table) {
      if (entry[0].test(scope)) {
        matched = entry;
        break;
      }
    }
    if (matched) break;
  }
  if (matched) {
    const [, message, code, retryable, hint] = matched;
    // "No video formats found" is a *symptom*. When the engine also reported that it has no
    // JavaScript runtime, that warning is the cause and is what the operator must be told about
    // (it is otherwise a single line nobody reads, or — until recently — was suppressed outright).
    const jsRuntimeMissing = /no supported javascript runtime|javascript runtime could be found/i.test(text);
    if (jsRuntimeMissing && ['PROVIDER_NO_FORMATS', 'PROVIDER_PLAYER_CHALLENGE', 'PROVIDER_FAILURE'].includes(code)) {
      const [, jsMessage, jsCode, jsRetryable, jsHint] = JS_RUNTIME_FAILURE;
      return { message: jsMessage, code: jsCode, retryable: jsRetryable, hint: jsHint, cause: code };
    }
    return { message, code, retryable, hint: hint ?? null };
  }
  return {
    message: 'The media engine could not complete this request.',
    code: 'PROVIDER_FAILURE',
    retryable: true,
    hint: 'Unrecognised engine failure — inspect the logged stderr tail.',
  };
}

/**
 * Normalizes the JavaScript runtime list into safe argv values.
 * Anything that is not a plain runtime name is discarded, so this can never become a flag
 * injection vector even if the value comes from an environment variable.
 *
 * @param {string|string[]|null|undefined} value
 * @returns {string[]}
 */
export function normalizeJsRuntimes(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  const seen = new Set();
  for (const entry of list) {
    const name = String(entry ?? '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) continue;
    seen.add(name);
  }
  return [...seen];
}

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;
// `authorization: Bearer xyz` must lose the token, not just the scheme word.
const SECRET_IN_TEXT = /((?:cookie|authorization|auth[-_]?token|access[-_]?token|refresh[-_]?token|api[-_]?key|password|passwd|secret)\s*[:=]\s*)((?:(?:bearer|basic|token)\s+)?\S+)/gi;
const STDERR_TAIL_LIMIT = 1_500;

/**
 * Keeps a bounded, credential-free excerpt of engine output for logs.
 * @param {unknown} text
 * @param {number} [limit]
 */
export function sanitizeEngineText(text, limit = STDERR_TAIL_LIMIT) {
  const cleaned = String(text ?? '')
    .replace(ANSI_PATTERN, '')
    .replace(SECRET_IN_TEXT, '$1[redacted]');
  return cleaned.length > limit ? cleaned.slice(-limit) : cleaned;
}

/**
 * Everything needed to diagnose an engine failure after the fact, and nothing that may be
 * returned to a client. Attached to the thrown error as `error.diagnostics` and logged as-is.
 *
 * @param {{ binaryPath: string, args: string[], jsRuntimes: string[], exitCode: number|null,
 *           signal?: string|null, timedOut?: boolean, durationMs: number, stderr?: string,
 *           classification?: { message: string, code: string, retryable: boolean, hint?: string|null } }} input
 */
export function buildEngineDiagnostics({
  binaryPath,
  args,
  jsRuntimes,
  exitCode,
  signal = null,
  timedOut = false,
  durationMs,
  stderr = '',
  classification = null,
}) {
  const stderrTail = sanitizeEngineText(stderr);
  const findings = [];
  if (/javascript runtime/i.test(stderrTail)) findings.push('js-runtime-missing');
  if (/n challenge|signature solving|nsig/i.test(stderrTail)) findings.push('player-challenge');
  if (/no video formats found/i.test(stderrTail)) findings.push('no-formats');
  if (/not a bot|sign in to confirm/i.test(stderrTail)) findings.push('bot-check');
  if (/http error 429|rate.?limit/i.test(stderrTail)) findings.push('rate-limited');
  if (/http error 403/i.test(stderrTail)) findings.push('forbidden');
  if (/temporary failure in name resolution|connection refused|network is unreachable|ssl/i.test(stderrTail)) {
    findings.push('network-egress');
  }

  return {
    engine: 'yt-dlp',
    binaryPath,
    platform: process.platform,
    jsRuntimes,
    args,
    exitCode: exitCode ?? null,
    signal: signal ?? null,
    timedOut: Boolean(timedOut),
    durationMs,
    code: classification?.code ?? (timedOut ? 'YTDLP_TIMEOUT' : null),
    hint: classification?.hint ?? null,
    findings,
    stderrTail,
  };
}
