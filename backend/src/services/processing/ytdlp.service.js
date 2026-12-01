import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  MediaUnavailableError,
  ProviderError,
  TimeoutError,
} from '../../utils/errors.js';
import { delay } from '../../utils/async.js';
import { currentRequestContext } from '../../utils/request-store.js';
import { classifyEngineFailure, describeRetryAfter, ENGINE_CATEGORIES } from './engine-errors.js';
import { DEFAULT_RETRY_POLICY, planRetry } from './retry-policy.js';

const PROGRESS_PREFIX = '__MEDIADOCK_PROGRESS__';

/** Correlation fields shared by every engine log line (never contains user or media content). */
function requestFields(context = {}) {
  return {
    requestId: context.requestId ?? null,
    platform: context.platform ?? null,
    contentId: context.contentId ?? null,
  };
}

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
   *           logger: any, timeoutMs?: number, extractorRetries?: number,
   *           retry?: { maxAttempts?: number, baseMs?: number, maxMs?: number },
   *           now?: () => number, random?: () => number }} options
   */
  constructor({
    binaryPath,
    enabled,
    ffmpegPath = null,
    jsRuntimes = DEFAULT_JS_RUNTIMES,
    logger,
    timeoutMs = 60_000,
    extractorRetries = 1,
    retry = {},
    now = Date.now,
    random = Math.random,
  } = {}) {
    this.binaryPath = binaryPath;
    this.enabled = Boolean(enabled);
    this.ffmpegPath = ffmpegPath;
    this.jsRuntimes = normalizeJsRuntimes(jsRuntimes);
    this.logger = logger;
    this.timeoutMs = timeoutMs;
    // yt-dlp's own extractor retries are noise here: they hide the first failure, spend the whole
    // request budget (the production signature was ~34 s for one call) and make our backoff
    // invisible. One extractor attempt per call, with retries owned by `dumpJson`.
    this.extractorRetries = Math.max(0, Math.min(5, Number(extractorRetries) || 0));
    this.retry = { ...DEFAULT_RETRY_POLICY, ...retry };
    this.now = now;
    this.random = random;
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

  async #spawnOnce(binaryPath, args, { timeoutMs = this.timeoutMs, signal, onStdoutLine, cwd, quiet = false, context = {} } = {}) {
    const started = this.now();
    const requestContext = currentRequestContext();
    const diagnosticsContext = {
      platform: context.platform ?? requestContext?.platform ?? null,
      contentId: context.contentId ?? requestContext?.contentId ?? null,
      requestId: context.requestId ?? requestContext?.requestId ?? null,
      attempt: context.attempt ?? null,
      maxAttempts: context.maxAttempts ?? null,
      kind: context.kind ?? 'engine',
    };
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
        const classification = classifyEngineFailure(stderr, { timedOut: true });
        const diagnostics = buildEngineDiagnostics({
          binaryPath,
          args: this.#redactArgs(args),
          jsRuntimes: this.jsRuntimes,
          exitCode: null,
          signal: 'SIGKILL',
          timedOut: true,
          durationMs: this.now() - started,
          stderr,
          classification,
          context: diagnosticsContext,
        });
        if (!quiet) this.logger?.warn?.('yt-dlp timed out', diagnostics);
        const error = new TimeoutError(classification.message, {
          code: ENGINE_CATEGORIES.EXTRACTION_TIMEOUT,
          details: { timeoutMs },
        });
        error.category = ENGINE_CATEGORIES.EXTRACTION_TIMEOUT;
        error.retryable = false;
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
        const durationMs = this.now() - started;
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
            this.logger?.warn?.('media engine could not be started', { binaryPath, osCode, args: this.#redactArgs(args), ...diagnosticsContext });
          }
          const spawnError = classifyEngineFailure(stderr, { spawnFailed: true });
          const failure = engineStartFailure({ code: osCode }, binaryPath);
          failure.diagnostics = buildEngineDiagnostics({
            binaryPath,
            args: this.#redactArgs(args),
            jsRuntimes: this.jsRuntimes,
            exitCode: code,
            signal: signalName,
            durationMs,
            stderr,
            classification: spawnError,
            context: diagnosticsContext,
          });
          finish(reject, failure);
          return;
        }

        // A non-zero exit is the only moment the real reason for a failed discovery exists. Keep it
        // in the logs (never in the HTTP response): without it a production failure is
        // indistinguishable from any other and cannot be diagnosed after the fact.
        const classification = classifyEngineFailure(stderr, { exitCode: code });
        const diagnostics = buildEngineDiagnostics({
          binaryPath,
          args: this.#redactArgs(args),
          jsRuntimes: this.jsRuntimes,
          exitCode: code,
          signal: signalName,
          timedOut: false,
          durationMs,
          stderr,
          classification,
          context: diagnosticsContext,
        });
        // Note: this is the *process* verdict. The retry decision is logged one level up, in
        // `#runWithRetries`, together with the attempt number and whether another one will follow.
        if (!quiet) this.logger?.warn?.('engine process failed', diagnostics);

        // When the platform told us how long to wait, say so — "try again in 2 minutes" is far more
        // useful than "try again shortly", and it is the only actionable fact we have.
        const message = classification.category === ENGINE_CATEGORIES.RATE_LIMITED
          ? `${classification.message}${describeRetryAfter(classification.evidence.retryAfterSec)}`
          : classification.message;
        const error = new ProviderError(message, {
          code: classification.category,
          // A platform throttle is "try later" (503 + Retry-After), not a generic upstream fault.
          status: classification.category === ENGINE_CATEGORIES.RATE_LIMITED ? 503 : 502,
          // Only non-sensitive, stable fields are exposed to clients; stderr stays internal.
          details: {
            exitCode: code ?? null,
            engine: 'yt-dlp',
            reason: classification.reason,
            httpStatus: classification.evidence.httpStatus,
            retryAfterSec: classification.evidence.retryAfterSec,
          },
          retryable: classification.retryable,
        });
        error.category = classification.category;
        error.reason = classification.reason;
        error.httpStatus = classification.evidence.httpStatus;
        error.retryAfterSec = classification.evidence.retryAfterSec;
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
    const args = [
      '--no-playlist',
      '--no-color',
      '--socket-timeout',
      '20',
      // Fragment/HTTP retries for downloads stay generous; extractor retries are capped so one
      // discovery call cannot silently burn the whole request budget.
      '--retries',
      '2',
      '--extractor-retries',
      String(this.extractorRetries),
    ];
    for (const runtime of this.jsRuntimes) args.push('--js-runtimes', runtime);
    if (this.ffmpegPath) args.push('--ffmpeg-location', this.ffmpegPath);
    return args;
  }

  /**
   * Returns yt-dlp's metadata JSON for a media item. No download happens here.
   * @param {string} url
   */
  async dumpJson(url, { signal, timeoutMs, context = {} } = {}) {
    const status = await this.status();
    if (!status.available) {
      throw new MediaUnavailableError(
        'Stream discovery is not available on this server because the media engine is disabled or missing.',
        { reason: status.reason },
      );
    }
    const args = [...this.#baseArgs(), '--dump-single-json', '--skip-download', '--no-progress', url];
    const budgetMs = timeoutMs ?? Math.max(this.timeoutMs, 45_000);
    const { stdout } = await this.#runWithRetries(args, {
      signal,
      budgetMs,
      context: { ...context, kind: context.kind ?? 'discovery' },
    });
    try {
      return JSON.parse(stdout.trim().split('\n').filter(Boolean).pop() ?? '{}');
    } catch (error) {
      const classification = classifyEngineFailure('', { malformedJson: true });
      throw new ProviderError(classification.message, {
        code: classification.category,
        details: { reason: classification.reason, engine: 'yt-dlp' },
        cause: error,
        retryable: false,
      });
    }
  }

  /**
   * Runs one engine call under a bounded retry policy.
   *
   * Retries exist for exactly two reasons: the platform said "slow down" (429 / explicit throttle
   * text, with `Retry-After` honoured) or the connection failed. Everything else — private video,
   * DRM, a bot check, an unreadable extractor — fails on the first attempt and stays failed, because
   * retrying it only adds load to a server that the platform is already unwilling to serve.
   *
   * The attempt budget is the *whole* budget: each attempt gets whatever time is left, so enabling
   * retries can never stretch a request past its timeout.
   */
  async #runWithRetries(args, { signal, budgetMs, context = {} }) {
    const startedAt = this.now();
    const deadlineAt = startedAt + budgetMs;
    const maxAttempts = Math.max(1, this.retry.maxAttempts ?? 1);
    // Resolve the correlation once, here, where we still hold the ambient request context.
    const ambient = currentRequestContext();
    const baseContext = {
      requestId: context.requestId ?? ambient?.requestId ?? null,
      platform: context.platform ?? ambient?.platform ?? null,
      contentId: context.contentId ?? ambient?.contentId ?? null,
      kind: context.kind ?? 'discovery',
    };
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const remaining = deadlineAt - this.now();
      const attemptContext = { ...baseContext, attempt, maxAttempts };
      if (remaining < Math.min(this.retry.minAttemptMs ?? 1_000, budgetMs)) {
        throw lastError ?? new TimeoutError('Reading this media took too long on the server. Please try again.', {
          code: ENGINE_CATEGORIES.EXTRACTION_TIMEOUT,
          details: { budgetMs },
        });
      }
      try {
        const result = await this.#run(args, { signal, timeoutMs: remaining, context: attemptContext });
        if (attempt > 1) {
          this.logger?.info?.('media engine recovered on retry', {
            ...requestFields(attemptContext),
            attempt,
            maxAttempts,
            durationMs: this.now() - startedAt,
          });
        }
        return result;
      } catch (error) {
        lastError = error;
        if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error;

        const category = error?.category ?? error?.details?.category ?? error?.code ?? null;
        const decision = planRetry({
          category,
          attempt,
          maxAttempts,
          retryAfterSec: error?.retryAfterSec ?? error?.details?.retryAfterSec ?? null,
          nowMs: this.now(),
          deadlineAt,
          minAttemptMs: this.retry.minAttemptMs,
          baseMs: this.retry.baseMs,
          maxMs: this.retry.maxMs,
          random: this.random,
        });

        this.logger?.warn?.('engine attempt failed', {
          ...requestFields(attemptContext),
          category,
          reason: error?.reason ?? error?.details?.reason ?? null,
          httpStatus: error?.httpStatus ?? error?.details?.httpStatus ?? null,
          retryAfterSec: error?.retryAfterSec ?? error?.details?.retryAfterSec ?? null,
          attempt,
          maxAttempts,
          willRetry: decision.retry,
          retryReason: decision.reason,
          retryInMs: decision.retry ? decision.delayMs : null,
          totalElapsedMs: this.now() - startedAt,
        });

        if (!decision.retry) throw error;

        // Wait inside the same budget; an abort during the wait must surface as a cancellation.
        await delay(decision.delayMs, { signal });
      }
    }

    throw lastError;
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
 * Maps yt-dlp stderr into the stable engine taxonomy (see `services/processing/engine-errors.js`).
 *
 * Kept as a thin, backward-compatible wrapper: the classification itself now lives next to the
 * retry policy so that "what failed" and "is it worth retrying" cannot drift apart, and so the
 * nine categories can be tested without spawning a process.
 *
 * @param {string} stderr
 * @returns {{ message: string, code: string, retryable: boolean, hint: string|null, reason: string,
 *            evidence: { httpStatus: number|null, retryAfterSec: number|null, matched: string|null } }}
 */
export function summarizeYtDlpError(stderr) {
  const classification = classifyEngineFailure(stderr);
  return {
    message: classification.message,
    code: classification.category,
    retryable: classification.retryable,
    hint: classification.hint,
    reason: classification.reason,
    evidence: classification.evidence,
  };
}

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
  context = null,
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

  // Everything an operator needs to decide *what to do* about a failed extraction, in one record:
  // which request and which media, which executable, the exact argv, what the process did, how long
  // it took, whether we chose to retry, and the normalized category + evidence behind it.
  return {
    engine: 'yt-dlp',
    requestId: context?.requestId ?? null,
    kind: context?.kind ?? null,
    platform: context?.platform ?? process.platform,
    contentId: context?.contentId ?? null,
    attempt: context?.attempt ?? null,
    maxAttempts: context?.maxAttempts ?? null,
    binaryPath,
    os: process.platform,
    jsRuntimes,
    args,
    exitCode: exitCode ?? null,
    signal: signal ?? null,
    timedOut: Boolean(timedOut),
    durationMs,
    category: classification?.category ?? classification?.code ?? (timedOut ? 'EXTRACTION_TIMEOUT' : null),
    reason: classification?.reason ?? null,
    httpStatus: classification?.evidence?.httpStatus ?? null,
    retryAfterSec: classification?.evidence?.retryAfterSec ?? null,
    engineSaid: classification?.evidence?.matched ?? null,
    retryable: classification?.retryable ?? null,
    hint: classification?.hint ?? null,
    findings,
    stderrTail,
  };
}
