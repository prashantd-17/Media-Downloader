import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  YtDlpService,
  assertSpawnableEngine,
  buildEngineDiagnostics,
  engineStartFailure,
  negativeErrnoToCode,
  normalizeJsRuntimes,
  sanitizeEngineText,
  summarizeYtDlpError,
} from '../../src/services/processing/ytdlp.service.js';
import { silentLogger } from '../../src/config/logger.js';
import { MediaUnavailableError, ProviderError, TimeoutError } from '../../src/utils/errors.js';

const FAKE = path.join(import.meta.dirname, '..', 'fixtures', 'fake-ytdlp.mjs');
let workDir;

before(async () => {
  // Git preserves the executable bit, but be defensive on filesystems that drop it.
  await fs.promises.chmod(FAKE, 0o755);
  workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediadock-ytdlp-'));
});

after(async () => {
  if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true });
});

function service(overrides = {}) {
  return new YtDlpService({
    binaryPath: overrides.binaryPath ?? FAKE,
    enabled: overrides.enabled ?? true,
    logger: overrides.logger ?? silentLogger,
    timeoutMs: overrides.timeoutMs ?? 20_000,
    ...(overrides.jsRuntimes === undefined ? {} : { jsRuntimes: overrides.jsRuntimes }),
  });
}

/** Records every log record so tests can assert what an operator would actually see. */
function captureLogger() {
  const records = [];
  const push = (level) => (msg, ctx) => records.push({ level, msg, ...(ctx ?? {}) });
  return { records, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}

describe('YtDlpService', () => {
  it('probes the binary and caches the version', async () => {
    const engine = service();
    const status = await engine.status();
    assert.equal(status.available, true);
    assert.match(status.version, /2026\.11\.23/);
    assert.equal((await engine.status()).version, status.version);
  });

  it('reports disabled state without spawning anything', async () => {
    const engine = service({ enabled: false });
    const status = await engine.status();
    assert.equal(status.available, false);
    assert.match(status.reason, /ENABLE_YTDLP/);
    await assert.rejects(() => engine.dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ'), MediaUnavailableError);
  });

  it('reports a missing binary instead of crashing', async () => {
    const engine = service({ binaryPath: '/nonexistent/yt-dlp' });
    const status = await engine.status();
    assert.equal(status.available, false);
    assert.match(status.reason, /not found|YTDLP_PATH/i);
    await assert.rejects(() => engine.dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ'), MediaUnavailableError);
  });

  it('parses a dump-single-json payload', async () => {
    const json = await service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=ok');
    assert.equal(json.title, 'Fake fixture video');
    assert.equal(json.duration, 12);
    assert.ok(Array.isArray(json.formats));
  });

  it('classifies a private video as a non-retryable provider error', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=private'),
      (error) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'VIDEO_UNAVAILABLE');
        assert.equal(error.retryable, false);
        assert.match(error.message, /private/i);
        return true;
      },
    );
  });

  it('classifies members-only content', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=members'),
      (error) => error.code === 'VIDEO_UNAVAILABLE',
    );
  });

  it('rejects malformed engine output', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=malformed'),
      (error) => error.code === 'PROCESS_FAILED',
    );
  });

  it('downloads a format and emits progress from engine output', async () => {
    const dir = path.join(workDir, 'download-1');
    await fs.promises.mkdir(dir, { recursive: true });
    const progress = [];
    const file = await service().download({
      url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=ok',
      selector: '137+bestaudio',
      workDir: dir,
      mergeContainer: 'mp4',
      onProgress: (entry) => progress.push(entry),
    });
    assert.ok(fs.existsSync(file));
    assert.ok(fs.statSync(file).size > 0);
    assert.ok(progress.length >= 1, 'progress events were emitted');
    assert.equal(progress.at(-1).percent, 100);
  });

  it('reports a vanished format as a non-retryable error', async () => {
    const dir = path.join(workDir, 'download-2');
    await fs.promises.mkdir(dir, { recursive: true });
    await assert.rejects(
      () => service().download({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=format-gone', selector: '137', workDir: dir }),
      (error) => error.code === 'UNSUPPORTED_CONTENT',
    );
  });

  it('fails when the engine exits successfully but writes nothing', async () => {
    const dir = path.join(workDir, 'download-3');
    await fs.promises.mkdir(dir, { recursive: true });
    await assert.rejects(
      () => service().download({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=nofile', selector: '137', workDir: dir }),
      (error) => error.code === 'PROVIDER_NO_OUTPUT',
    );
  });

  it('enforces a timeout and kills the process', async (t) => {
    const dir = path.join(workDir, 'download-4');
    await fs.promises.mkdir(dir, { recursive: true });
    const engine = service({ timeoutMs: 400 });
    const started = Date.now();
    await assert.rejects(
      () => engine.download({ url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=slowdownload', selector: '137', workDir: dir, timeoutMs: 400 }),
      TimeoutError,
    );
    assert.ok(Date.now() - started < 5000);
    t.diagnostic('timeout path exercised');
  });

  it('aborts an in-flight download through an AbortSignal', async () => {
    const dir = path.join(workDir, 'download-5');
    await fs.promises.mkdir(dir, { recursive: true });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('cancelled by test')), 150);
    await assert.rejects(
      () => service().download({
        url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=slowdownload',
        selector: '137',
        workDir: dir,
        signal: controller.signal,
      }),
      /cancelled/i,
    );
  });

  it('passes values as argv elements, never through a shell', async () => {
    const dir = path.join(workDir, 'download-6');
    await fs.promises.mkdir(dir, { recursive: true });
    const canary = path.join(workDir, 'shell-injection-canary');
    // If any value were interpolated into a shell string, this file would be created.
    const file = await service().download({
      url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=ok',
      selector: `137; touch ${canary}`,
      workDir: dir,
    });
    assert.equal(fs.existsSync(canary), false, 'no shell interpolation occurred');
    assert.ok(fs.existsSync(file));
  });

  it('enables the configured JavaScript runtime on every engine call', async () => {
    const json = await service().dumpJson('https://www.youtube.com/watch?v=argvecho001');
    const index = json.argv.indexOf('--js-runtimes');
    assert.notEqual(index, -1, 'yt-dlp must be told which JS runtime to use');
    assert.equal(json.argv[index + 1], 'node');
    // The warning channel is the ONLY place yt-dlp explains a missing JS runtime, so it must not
    // be suppressed any more.
    assert.equal(json.argv.includes('--no-warnings'), false);
  });

  it('omits the flag when the operator deliberately disables JS runtimes', async () => {
    const json = await service({ jsRuntimes: [] }).dumpJson('https://www.youtube.com/watch?v=argvecho001');
    assert.equal(json.argv.includes('--js-runtimes'), false);
  });

  it('classifies a JS-runtime-less "no formats" failure and keeps stderr out of the response', async () => {
    const logger = captureLogger();
    await assert.rejects(
      () => service({ logger }).dumpJson('https://www.youtube.com/watch?v=jslessvid01'),
      (error) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'PLAYER_CHALLENGE_FAILED');
        assert.equal(error.retryable, false);
        // Nothing internal may reach an HTTP client: only a stable exit code is exposed.
        assert.equal(error.details.stderr, undefined);
        assert.doesNotMatch(JSON.stringify(error.details), /No supported JavaScript runtime/);
        assert.equal(error.details.exitCode, 1);
        // ... while the full diagnosis survives in memory/logs.
        assert.equal(error.diagnostics.exitCode, 1);
        assert.equal(error.diagnostics.timedOut, false);
        assert.equal(error.diagnostics.binaryPath, FAKE);
        assert.ok(error.diagnostics.durationMs >= 0);
        assert.match(error.diagnostics.stderrTail, /No supported JavaScript runtime/);
        assert.ok(error.diagnostics.findings.includes('js-runtime-missing'));
        assert.ok(error.diagnostics.findings.includes('no-formats'));
        assert.deepEqual(error.diagnostics.jsRuntimes, ['node']);
        return true;
      },
    );
    const logged = logger.records.find((record) => record.level === 'warn' && /engine process failed/.test(record.msg));
    assert.ok(logged, 'the failure must be logged at warn level, where production actually records it');
    assert.equal(logged.category, 'PLAYER_CHALLENGE_FAILED');
    assert.ok(logged.stderrTail.length > 0);
  });

  it('reports empty format lists from the engine as a classified failure', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=noformats01'),
      (error) => error.code === 'EMPTY_FORMATS' && error.diagnostics.findings.includes('no-formats'),
    );
  });

  it('records timeout diagnostics instead of an anonymous timeout', async () => {
    const logger = captureLogger();
    const engine = service({ logger, timeoutMs: 300 });
    await assert.rejects(
      () => engine.dumpJson('https://www.youtube.com/watch?v=slowdump001', { timeoutMs: 300 }),
      (error) => {
        assert.ok(error instanceof TimeoutError);
        assert.equal(error.diagnostics.timedOut, true);
        assert.equal(error.diagnostics.signal, 'SIGKILL');
        assert.equal(error.details.timeoutMs, 300);
        return true;
      },
    );
    assert.ok(logger.records.some((record) => record.level === 'warn' && /timed out/.test(record.msg)));
    // The SIGKILL that follows is a consequence of the timeout, never reported as another failure.
    assert.equal(
      logger.records.some((record) => /exited non-zero/.test(record.msg)),
      false,
      'a timeout must not also be logged as an engine failure',
    );
  });

  it('probes the JavaScript runtimes it was configured with', async () => {
    const runtimes = await service({ jsRuntimes: ['node'] }).probeJsRuntimes();
    assert.equal(runtimes.length, 1);
    assert.equal(runtimes[0].name, 'node');
    assert.equal(runtimes[0].available, true);
    assert.match(runtimes[0].version, /^v\d+/);

    const logger = captureLogger();
    const missing = await service({ jsRuntimes: ['deno'], logger }).probeJsRuntimes();
    assert.equal(missing[0].available, false);
    assert.equal(missing[0].version, null);
    assert.equal(
      logger.records.some((record) => record.level === 'warn'),
      false,
      'probing for an absent runtime is expected and must not look like an engine failure',
    );
  });
});

describe('summarizeYtDlpError', () => {
  // [stderr, category, retryable, reason]
  const cases = [
    ['ERROR: Private video', 'VIDEO_UNAVAILABLE', false, 'private'],
    ['ERROR: This video is only available to Music Premium members', 'VIDEO_UNAVAILABLE', false, 'member-only'],
    ['ERROR: Sign in to confirm your age', 'VIDEO_UNAVAILABLE', false, 'age-restricted'],
    ['ERROR: The uploader has not made this video available in your country', 'VIDEO_UNAVAILABLE', false, 'geo-blocked'],
    ['ERROR: Video unavailable', 'VIDEO_UNAVAILABLE', false, 'removed'],
    ['ERROR: This live event will begin in 2 hours', 'UNSUPPORTED_CONTENT', false, 'live'],
    ['ERROR: Requested format is not available', 'UNSUPPORTED_CONTENT', false, 'format-unavailable'],
    ['ERROR: unprotected stream protected by drm', 'UNSUPPORTED_CONTENT', false, 'drm'],
    ['ERROR: Unable to download webpage: timed out', 'NETWORK_ERROR', true, 'network'],
    ['something unexpected', 'EXTRACTION_FAILED', false, 'unclassified'],
    // Production strings observed from yt-dlp 2026.x on datacenter IPs. These used to fall through
    // to the opaque "The media engine could not complete this request." message.
    ['ERROR: [youtube] abc: No video formats found!', 'EMPTY_FORMATS', false, 'no-formats'],
    [
      'ERROR: [youtube] abc: No supported JavaScript runtime could be found. Only deno is enabled by default',
      'PLAYER_CHALLENGE_FAILED',
      false,
      'js-runtime',
    ],
    // A "no formats" symptom with a runtime warning as the cause must report the cause.
    [
      'WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default\nERROR: [youtube] abc: No video formats found!',
      'PLAYER_CHALLENGE_FAILED',
      false,
      'js-runtime',
    ],
    // A failed player challenge is deterministic within a request: retrying it would just double
    // the pressure on the platform, so it is deliberately not auto-retried.
    ['ERROR: [youtube] abc: n challenge solving failed: Some formats may be missing.', 'PLAYER_CHALLENGE_FAILED', false, 'player-challenge'],
    ['ERROR: [youtube] abc: Unable to download API page: HTTP Error 429: Too Many Requests', 'RATE_LIMITED', true, 'http-429'],
    ["ERROR: [youtube] abc: This content isn't available, try again later.", 'RATE_LIMITED', true, 'session-throttled'],
    ['ERROR: [youtube] abc: Unable to download API page: HTTP Error 403: Forbidden', 'EXTRACTION_FAILED', false, 'http-403'],
    [
      "ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser",
      'PLAYER_CHALLENGE_FAILED',
      false,
      'bot-check',
    ],
    ['ERROR: Unsupported URL: https://example.com/x', 'UNSUPPORTED_CONTENT', false, 'unsupported-url'],
    ['ERROR: [youtube] abc: The uploader has not made this video available', 'VIDEO_UNAVAILABLE', false, 'geo-blocked'],
    ['ERROR: ffmpeg not found. Please install or provide the path using --ffmpeg-location', 'FFMPEG_UNAVAILABLE', false, 'ffmpeg-missing'],
    ['ERROR: unable to write data: No space left on device', 'STORAGE_UNAVAILABLE', false, 'disk-full'],
  ];

  for (const [stderr, code, retryable, reason] of cases) {
    it(`maps "${stderr.slice(0, 40)}…" to ${code}`, () => {
      const result = summarizeYtDlpError(stderr);
      assert.equal(result.code, code);
      assert.equal(result.retryable, retryable);
      assert.equal(result.reason, reason);
      assert.ok(result.message.length > 0);
    });
  }

  it('reports the HTTP status and Retry-After it actually saw as evidence', () => {
    const result = summarizeYtDlpError('ERROR: unable to download video data: HTTP Error 429: Too Many Requests (retry-after: 120)');
    assert.equal(result.code, 'RATE_LIMITED');
    assert.equal(result.evidence.httpStatus, 429);
    assert.equal(result.evidence.retryAfterSec, 120);
  });

  it('does not claim RATE_LIMITED for an unrelated failure that merely mentions "limit"', () => {
    // e.g. "--max-filesize ... limit" appears in ordinary ffmpeg/format errors.
    const result = summarizeYtDlpError('ERROR: file is larger than max-filesize limit of 512M');
    assert.notEqual(result.code, 'RATE_LIMITED');
  });

  it('handles empty stderr', () => {
    assert.equal(summarizeYtDlpError('').code, 'EXTRACTION_FAILED');
    assert.equal(summarizeYtDlpError(undefined).code, 'EXTRACTION_FAILED');
  });
});

describe('engine launch failures are classified, never anonymous', () => {
  it('rejects an empty engine path with a configuration error', () => {
    assert.throws(() => assertSpawnableEngine('   ', 'linux'), (error) => error.code === 'ENGINE_NOT_CONFIGURED');
  });

  it('refuses a .cmd/.bat shim on Windows instead of building a shell command', () => {
    assert.throws(
      () => assertSpawnableEngine('C:\\tools\\yt-dlp.cmd', 'win32'),
      (error) => error.code === 'ENGINE_CONFIGURATION' && /yt-dlp\.exe/.test(error.details.hint),
    );
    // The same path is fine on a platform where it is just a filename.
    assert.equal(assertSpawnableEngine('C:\\tools\\yt-dlp.cmd', 'linux'), 'C:\\tools\\yt-dlp.cmd');
    // The official Windows executable is accepted as-is.
    assert.equal(assertSpawnableEngine('C:\\tools\\yt-dlp.exe', 'win32'), 'C:\\tools\\yt-dlp.exe');
  });

  it('recognizes the negative errno Node reports when a spawn fails', () => {
    assert.equal(negativeErrnoToCode(-2), 'ENOENT');
    assert.equal(negativeErrnoToCode(-13), 'EACCES');
    assert.equal(negativeErrnoToCode(-1), 'EPERM');
    assert.equal(negativeErrnoToCode(-99), 'UNKNOWN');
    // Ordinary exits are not launch failures.
    assert.equal(negativeErrnoToCode(0), null);
    assert.equal(negativeErrnoToCode(1), null);
    assert.equal(negativeErrnoToCode(null), null);
  });

  it('maps OS spawn codes to an actionable, non-retryable error', () => {
    const enoent = engineStartFailure(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), 'yt-dlp');
    assert.equal(enoent.code, 'ENGINE_UNAVAILABLE');
    assert.equal(enoent.retryable, false);
    assert.equal(enoent.expose, true);
    assert.equal(enoent.details.osCode, 'ENOENT');
    assert.match(enoent.details.hint, /YTDLP_PATH|PATH/);
    // The original error survives for the logs.
    assert.equal(enoent.cause.code, 'ENOENT');
  });

  it('surfaces a missing executable as ENGINE_UNAVAILABLE when the download starts', async () => {
    // Probe first (the binary exists), then remove it: the cached status still says "available",
    // so the failure happens at spawn time — exactly the case that used to become INTERNAL_ERROR.
    const copy = path.join(workDir, `fake-ytdlp-${process.pid}.mjs`);
    await fs.promises.copyFile(FAKE, copy);
    await fs.promises.chmod(copy, 0o755);
    const engine = service({ binaryPath: copy });
    assert.equal((await engine.status()).available, true);
    await fs.promises.rm(copy, { force: true });

    await assert.rejects(
      () => engine.downloadStream({
        url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
        selector: '137',
        workDir,
        baseName: 'source-video',
      }),
      (error) => {
        assert.equal(error.code, 'ENGINE_UNAVAILABLE');
        assert.equal(error.retryable, false);
        assert.equal(error.details.osCode, 'ENOENT');
        return true;
      },
    );
  });
});

describe('engine diagnostics', () => {
  it('normalizes runtime names and refuses anything that could become a flag', () => {
    assert.deepEqual(normalizeJsRuntimes('node'), ['node']);
    assert.deepEqual(normalizeJsRuntimes('node, deno ,NODE'), ['node', 'deno']);
    assert.deepEqual(normalizeJsRuntimes(['quickjs', 'bun']), ['quickjs', 'bun']);
    assert.deepEqual(normalizeJsRuntimes(''), []);
    assert.deepEqual(normalizeJsRuntimes(undefined), []);
    // Never allow an argv-shaped value to be injected through configuration.
    assert.deepEqual(normalizeJsRuntimes(['--exec=rm -rf /', 'no de', '../node', 'node']), ['node']);
  });

  it('strips ANSI colouring and credentials from captured output', () => {
    const raw = '\u001b[0;31mERROR:\u001b[0m cookie: SECRET123 authorization=Bearer abc.def --api-key: k3y';
    const clean = sanitizeEngineText(raw);
    assert.doesNotMatch(clean, /SECRET123/);
    assert.doesNotMatch(clean, /abc\.def/);
    assert.doesNotMatch(clean, /k3y/);
    assert.match(clean, /\[redacted\]/);
    assert.doesNotMatch(clean, /\u001b/);
  });

  it('bounds the captured excerpt so a runaway engine cannot flood the log', () => {
    const huge = 'x'.repeat(10_000);
    assert.equal(sanitizeEngineText(huge).length, 1_500);
    assert.ok(sanitizeEngineText(huge, 10).length === 10);
  });

  it('summarizes an engine failure into log-ready fields', () => {
    const diagnostics = buildEngineDiagnostics({
      binaryPath: '/usr/local/bin/yt-dlp',
      args: ['--js-runtimes', 'node', '--dump-single-json', 'https://www.youtube.com/watch?v=…'],
      jsRuntimes: ['node'],
      exitCode: 1,
      durationMs: 17_100,
      stderr: 'ERROR: [youtube] abc: No video formats found!\n',
      classification: summarizeYtDlpError('ERROR: [youtube] abc: No video formats found!'),
    });
    assert.equal(diagnostics.engine, 'yt-dlp');
    assert.equal(diagnostics.binaryPath, '/usr/local/bin/yt-dlp');
    assert.equal(diagnostics.exitCode, 1);
    assert.equal(diagnostics.timedOut, false);
    assert.equal(diagnostics.durationMs, 17_100);
    assert.equal(diagnostics.category, 'EMPTY_FORMATS');
    assert.ok(diagnostics.hint.length > 0);
    assert.deepEqual(diagnostics.findings, ['no-formats']);
    assert.equal(diagnostics.platform, process.platform);
  });
});

describe('retry policy applied to the real engine wrapper', () => {
  /** A fresh state dir per test: the fake engine counts its own invocations there. */
  async function withStateDir(run) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediadock-retry-'));
    const previous = process.env.FAKE_YTDLP_STATE_DIR;
    process.env.FAKE_YTDLP_STATE_DIR = dir;
    try {
      return await run(dir);
    } finally {
      if (previous === undefined) delete process.env.FAKE_YTDLP_STATE_DIR;
      else process.env.FAKE_YTDLP_STATE_DIR = previous;
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  const invocations = (dir) => {
    const file = path.join(dir, 'runs.log');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  };

  // Fast timings: the policy, not the wall clock, is what these tests assert.
  const engine = (overrides = {}) => new YtDlpService({
    binaryPath: FAKE,
    enabled: true,
    logger: overrides.logger ?? silentLogger,
    timeoutMs: overrides.timeoutMs ?? 20_000,
    retry: { maxAttempts: 2, baseMs: 1, maxMs: 20, ...(overrides.retry ?? {}) },
    ...(overrides.extractorRetries === undefined ? {} : { extractorRetries: overrides.extractorRetries }),
  });

  it('retries one transient 429 and succeeds, recording every attempt', async () => {
    await withStateDir(async (dir) => {
      const logger = captureLogger();
      const json = await engine({ logger }).dumpJson('https://www.youtube.com/watch?v=rl429once01', {
        context: { requestId: 'req-retry-1', platform: 'youtube', contentId: 'rl429once01' },
      });

      assert.equal(json.title, 'Fake fixture video', 'the retry produced a real payload');
      assert.equal(invocations(dir), 2, 'exactly one retry, not a retry storm');

      const failures = logger.records.filter((record) => record.msg === 'engine attempt failed');
      assert.equal(failures.length, 1);
      assert.equal(failures[0].category, 'RATE_LIMITED');
      assert.equal(failures[0].httpStatus, 429);
      assert.equal(failures[0].willRetry, true);
      assert.equal(failures[0].attempt, 1);
      assert.equal(failures[0].requestId, 'req-retry-1');
      assert.equal(failures[0].platform, 'youtube');
      assert.equal(failures[0].contentId, 'rl429once01');

      const recovered = logger.records.find((record) => record.msg === 'media engine recovered on retry');
      assert.ok(recovered, 'a recovery must be visible in the log, not silent');
      assert.equal(recovered.attempt, 2);
    });
  });

  it('stops after the configured attempts on a persistent 429 and keeps the evidence', async () => {
    await withStateDir(async (dir) => {
      const logger = captureLogger();
      const started = Date.now();
      await assert.rejects(
        () => engine({ logger, retry: { maxAttempts: 2 } }).dumpJson('https://www.youtube.com/watch?v=rl429alwys1'),
        (error) => {
          assert.equal(error.code, 'RATE_LIMITED');
          assert.equal(error.retryable, true);
          assert.equal(error.httpStatus, 429);
          assert.equal(error.diagnostics.attempt, 2);
          assert.equal(error.diagnostics.maxAttempts, 2);
          assert.equal(error.diagnostics.category, 'RATE_LIMITED');
          assert.ok(error.diagnostics.durationMs >= 0);
          return true;
        },
      );
      assert.equal(invocations(dir), 2, 'bounded attempts: two engine calls, not more');
      assert.ok(Date.now() - started < 5_000, 'backoff stays small and bounded');

      const failures = logger.records.filter((record) => record.msg === 'engine attempt failed');
      assert.deepEqual(failures.map((record) => record.willRetry), [true, false]);
      assert.equal(failures[1].retryReason, 'attempts-exhausted');
    });
  });

  it('never retries a permanent failure (private video)', async () => {
    await withStateDir(async (dir) => {
      await assert.rejects(
        () => engine().dumpJson('https://www.youtube.com/watch?v=privatevid1&case=private'),
        (error) => error.code === 'VIDEO_UNAVAILABLE' && error.retryable === false,
      );
      assert.equal(invocations(dir), 1, 'a private video will still be private a second later');
    });
  });

  it('refuses to retry when the platform asks for a longer wait than the policy allows', async () => {
    await withStateDir(async (dir) => {
      const logger = captureLogger();
      await assert.rejects(
        () => engine({ logger }).dumpJson('https://www.youtube.com/watch?v=rl429wait01'),
        (error) => {
          assert.equal(error.code, 'RATE_LIMITED');
          assert.equal(error.retryAfterSec, 120, 'Retry-After is parsed out of stderr');
          return true;
        },
      );
      assert.equal(invocations(dir), 1, 'retrying 120 s early would deepen the limit');
      const failure = logger.records.find((record) => record.msg === 'engine attempt failed');
      assert.equal(failure.retryAfterSec, 120);
      assert.equal(failure.retryReason, 'retry-after-exceeds-max');
    });
  });

  it('retries a dropped connection but not a timeout', async () => {
    await withStateDir(async (dir) => {
      const json = await engine().dumpJson('https://www.youtube.com/watch?v=netonce0001');
      assert.equal(json.title, 'Fake fixture video');
      assert.equal(invocations(dir), 2, 'network errors are transient by definition');
    });
  });

  it('does not retry an extraction timeout, which is governed by the caller budget', async () => {
    await withStateDir(async (dir) => {
      await assert.rejects(
        () => engine().dumpJson('https://www.youtube.com/watch?v=slowdump001', { timeoutMs: 250 }),
        (error) => error.code === 'EXTRACTION_TIMEOUT',
      );
      assert.equal(invocations(dir), 1, 'a timed-out attempt consumed the budget already');
    });
  });

  it('attaches the ambient request id to failures raised outside the request object', async () => {
    const { runWithRequestContext } = await import('../../src/utils/request-store.js');
    const logger = captureLogger();
    await withStateDir(async () => {
      await assert.rejects(() => runWithRequestContext({ requestId: 'req-ambient-42' }, () => (
        engine({ logger }).dumpJson('https://www.youtube.com/watch?v=privatevid1&case=private')
      )), (error) => {
        assert.equal(error.diagnostics.requestId, 'req-ambient-42');
        return true;
      });
    });
    const failure = logger.records.find((record) => record.msg === 'engine attempt failed');
    assert.equal(failure.requestId, 'req-ambient-42', 'the log line and the diagnostics agree');
  });

  it('caps yt-dlp\'s own extractor retries so one call cannot consume the whole budget', async () => {
    const json = await engine({ extractorRetries: 1 }).dumpJson('https://www.youtube.com/watch?v=argvecho001');
    const index = json.argv.indexOf('--extractor-retries');
    assert.notEqual(index, -1, 'the flag must be present and explicit');
    assert.equal(json.argv[index + 1], '1');
  });
});
