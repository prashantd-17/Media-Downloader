import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { YtDlpService, summarizeYtDlpError } from '../../src/services/processing/ytdlp.service.js';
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
    logger: silentLogger,
    timeoutMs: overrides.timeoutMs ?? 20_000,
  });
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
    assert.match(status.reason, /not found/i);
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
        assert.equal(error.code, 'PROVIDER_PRIVATE');
        assert.equal(error.retryable, false);
        assert.match(error.message, /private/i);
        return true;
      },
    );
  });

  it('classifies members-only content', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=members'),
      (error) => error.code === 'PROVIDER_RESTRICTED',
    );
  });

  it('rejects malformed engine output', async () => {
    await assert.rejects(
      () => service().dumpJson('https://www.youtube.com/watch?v=aqz-KE-bpKQ&case=malformed'),
      (error) => error.code === 'PROVIDER_MALFORMED_RESPONSE',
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
      (error) => error.code === 'PROVIDER_FORMAT_UNAVAILABLE',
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
});

describe('summarizeYtDlpError', () => {
  const cases = [
    ['ERROR: Private video', 'PROVIDER_PRIVATE', false],
    ['ERROR: This video is only available to Music Premium members', 'PROVIDER_RESTRICTED', false],
    ['ERROR: Sign in to confirm your age', 'PROVIDER_RESTRICTED', false],
    ['ERROR: The uploader has not made this video available in your country', 'PROVIDER_GEO_BLOCKED', false],
    ['ERROR: Video unavailable', 'PROVIDER_UNAVAILABLE', false],
    ['ERROR: This live event will begin in 2 hours', 'PROVIDER_LIVE_UNSUPPORTED', false],
    ['ERROR: Requested format is not available', 'PROVIDER_FORMAT_UNAVAILABLE', false],
    ['ERROR: unprotected stream protected by drm', 'PROVIDER_DRM', false],
    ['ERROR: Unable to download webpage: timed out', 'PROVIDER_UNREACHABLE', true],
    ['something unexpected', 'PROVIDER_FAILURE', true],
  ];

  for (const [stderr, code, retryable] of cases) {
    it(`maps "${stderr.slice(0, 40)}…" to ${code}`, () => {
      const result = summarizeYtDlpError(stderr);
      assert.equal(result.code, code);
      assert.equal(result.retryable, retryable);
      assert.ok(result.message.length > 0);
    });
  }

  it('handles empty stderr', () => {
    assert.equal(summarizeYtDlpError('').code, 'PROVIDER_FAILURE');
    assert.equal(summarizeYtDlpError(undefined).code, 'PROVIDER_FAILURE');
  });
});
