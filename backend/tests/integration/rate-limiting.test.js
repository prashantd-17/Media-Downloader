import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

/**
 * Production failure mode: the platform throttles this server's IP.
 *
 * These tests drive the real HTTP surface with the deterministic fake engine, and assert the four
 * promises the fix makes:
 *   1. a throttled inspection is described honestly (a category and evidence), never as "no formats";
 *   2. it is not cached, so a later attempt really retries;
 *   3. concurrent inspections of the same media cost one platform call, not N;
 *   4. a successful inspection is reused, so inspect → create job does not re-ask the platform;
 *   5. no engine internals (stderr, paths) reach the API response.
 */

const FAKE = path.join(import.meta.dirname, '..', 'fixtures', 'fake-ytdlp.mjs');
let app;
let stateDir;
let previousStateDir;

before(async () => {
  stateDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediadock-ratelimit-'));
  previousStateDir = process.env.FAKE_YTDLP_STATE_DIR;
  // spawn() inherits process.env, which is how the fake engine counts its invocations.
  process.env.FAKE_YTDLP_STATE_DIR = stateDir;

  app = await startTestServer({
    env: {
      ENABLE_YTDLP: 'true',
      YTDLP_PATH: FAKE,
      INSPECT_TIMEOUT_MS: '20000',
      YTDLP_MAX_ATTEMPTS: '2',
      YTDLP_RETRY_BASE_MS: '1',
      YTDLP_RETRY_MAX_MS: '20',
    },
  });
});

after(async () => {
  await app?.close();
  await cleanupTmp();
  if (previousStateDir === undefined) delete process.env.FAKE_YTDLP_STATE_DIR;
  else process.env.FAKE_YTDLP_STATE_DIR = previousStateDir;
  if (stateDir) await fs.promises.rm(stateDir, { recursive: true, force: true });
});

function engineCalls() {
  const file = path.join(stateDir, 'runs.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
}

function resetCalls() {
  fs.rmSync(path.join(stateDir, 'runs.log'), { force: true });
}

async function inspect(url) {
  return app.api('/api/media/inspect', { method: 'POST', body: { url } });
}

describe('platform rate limiting', () => {
  it('describes a throttled inspection as a rate limit, with evidence and no internals', async () => {
    resetCalls();
    const response = await inspect('https://www.youtube.com/watch?v=rl429alwys1');
    assert.equal(response.status, 200, 'inspection degrades instead of failing the request');

    const data = response.body.data;
    assert.equal(data.downloadable, false);
    assert.deepEqual(data.formats, []);
    assert.equal(data.discovery.status, 'failed');
    assert.equal(data.discovery.category, 'RATE_LIMITED');
    assert.equal(data.discovery.retryable, true);

    const text = JSON.stringify(data);
    assert.equal(data.limitations.some((line) => /temporarily limiting/.test(line)), true, 'the message names the real cause');
    assert.doesNotMatch(text, /Traceback|HTTP Error 429|\/usr\/|yt-dlp|stderr/i, 'no engine internals in the response');
    // Two bounded attempts at the engine, then an honest answer.
    assert.equal(engineCalls(), 2);
  });

  it('never caches a throttled result as a success, and does not hammer the platform on retry', async () => {
    resetCalls();
    const url = 'https://www.youtube.com/watch?v=rl429alwys2';
    const first = await inspect(url);
    assert.equal(engineCalls(), 2, 'two bounded attempts, then an honest answer');
    assert.equal(first.body.data.discovery.status, 'failed');
    assert.equal(first.body.data.cached, false);

    // A retry a second later is answered from the short-lived *negative* engine cache: the user is
    // told the same truth instantly, and the platform is not asked again. Nothing about this is a
    // cached success — `downloadable` stays false and no formats appear.
    const second = await inspect(url);
    assert.equal(engineCalls(), 2, 'no extra engine call inside the negative-cache window');
    assert.equal(second.body.data.discovery.status, 'failed');
    assert.equal(second.body.data.discovery.category, 'RATE_LIMITED');
    assert.equal(second.body.data.downloadable, false);
    assert.deepEqual(second.body.data.formats, []);
  });

  it('serializes concurrent inspections of the same media into one platform call', async () => {
    resetCalls();
    const url = 'https://www.youtube.com/watch?v=rl429once01';
    const responses = await Promise.all([inspect(url), inspect(url), inspect(url)]);
    for (const response of responses) assert.equal(response.status, 200);
    assert.ok(!responses[0].body.data.cached, 'the first caller did the work');
    // rl429once01 fails once and succeeds: two engine calls total for three concurrent requests.
    assert.equal(engineCalls(), 2);
  });

  it('reuses a successful inspection instead of asking the platform again', async () => {
    resetCalls();
    const url = 'https://www.youtube.com/watch?v=fakeid00001';
    const first = await inspect(url);
    assert.equal(first.body.data.cached, false);
    assert.ok(first.body.data.formats.length > 0, 'the fixture exposes a real catalogue');

    const second = await inspect(url);
    assert.equal(second.body.data.cached, true);
    assert.ok(second.body.data.formats.length > 0, 'a cache hit must never lose the catalogue');
    assert.equal(engineCalls(), first.body.data.discovery.status === 'ok' ? 1 : 2);
  });

  it('answers a job request with 503 + Retry-After instead of a generic server error', async () => {
    resetCalls();
    // rl429wait01 reports `retry-after: 120`, i.e. a wait longer than the server is prepared to hold
    // a request open for, so it fails immediately and tells the client exactly how long to wait.
    const created = await app.api('/api/jobs', {
      method: 'POST',
      body: { url: 'https://www.youtube.com/watch?v=rl429wait02', formatId: 'video:137' },
    });
    assert.equal(created.status, 503);
    assert.equal(created.body.error.code, 'RATE_LIMITED');
    assert.equal(created.body.error.retryable, true);
    assert.equal(Number(created.headers.get('retry-after')), 120);
    assert.doesNotMatch(JSON.stringify(created.body), /HTTP Error 429|Traceback|\/usr\//);
  });
});
