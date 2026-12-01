import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

const servers = [];
async function start(options) {
  const server = await startTestServer(options);
  servers.push(server);
  return server;
}

after(async () => {
  for (const server of servers) await server.close().catch(() => {});
  await cleanupTmp();
});

async function expectFailure(server, body, expectedCodes) {
  const created = await server.api('/api/jobs', { method: 'POST', body });
  if (created.status !== 202) {
    assert.ok(expectedCodes.includes(created.body.error?.code), `unexpected pre-flight error: ${JSON.stringify(created.body)}`);
    return { preflight: created.body.error };
  }
  const job = await server.waitForJob(created.body.data.jobId, created.body.data.accessToken);
  assert.equal(job.status, 'failed');
  assert.ok(expectedCodes.includes(job.error.code), `expected one of ${expectedCodes}, got ${job.error.code}: ${job.error.message}`);
  assert.ok(job.error.message.length > 10);
  return { job };
}

describe('media tooling failures', () => {
  it('reports degraded health and refuses jobs when FFmpeg is missing', async () => {
    const broken = await start({ env: { FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' } });

    const health = await broken.api('/api/health');
    assert.equal(health.status, 200, 'liveness stays 200 so the platform does not kill the service');
    assert.equal(health.body.data.status, 'degraded');
    assert.equal(health.body.data.checks.ffmpeg.available, false);
    assert.equal(health.body.data.checks.ffprobe.available, false);

    const ready = await broken.api('/api/health/ready');
    assert.equal(ready.status, 503);
    assert.equal(ready.body.data.ready, false);

    const created = await broken.api('/api/jobs', { method: 'POST', body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' } });
    assert.equal(created.status, 503);
    assert.equal(created.body.error.code, 'FFMPEG_UNAVAILABLE');
  });

  it('fails the job with a meaningful error when FFmpeg cannot process the media', async () => {
    const server = await start();
    const { job } = await expectFailure(
      server,
      { url: 'https://media.test/broken', formatId: 'stub:broken:merge' },
      ['FFMPEG_FAILED', 'VERIFY_MISSING_FILE', 'PROBE_MISSING_FILE'],
    );
    assert.equal(job.actions.canDownload, false);
  });
});

describe('storage failures', () => {
  it('reports the service as down and refuses jobs when temp storage is unusable', async () => {
    // A regular file used as the temp *directory* makes storage initialization fail immediately
    // and deterministically (a /proc path hangs in some container runtimes).
    const blockingFile = path.join(os.tmpdir(), `mediadock-blocked-${process.pid}`);
    await fs.promises.writeFile(blockingFile, 'not a directory');
    const server = await start({ env: { TEMP_DIR: blockingFile } });
    after(() => fs.promises.rm(blockingFile, { force: true }));
    const health = await server.api('/api/health');
    assert.equal(health.body.data.status, 'down');
    assert.equal(health.body.data.checks.storage.ready, false);

    const ready = await server.api('/api/health/ready');
    assert.equal(ready.status, 503);

    // The API accepts the job (it cannot know yet), then the pipeline fails it honestly.
    const created = await server.api('/api/jobs', { method: 'POST', body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' } });
    assert.equal(created.status, 202);
    const job = await server.waitForJob(created.body.data.jobId, created.body.data.accessToken);
    assert.equal(job.status, 'failed');
    assert.ok(['STORAGE_UNAVAILABLE', 'INTERNAL_ERROR', 'PROCESSING_FAILED'].includes(job.error.code));
  });
});

describe('provider failures', () => {
  it('reports a provider metadata failure without hiding it', async () => {
    const server = await start({ behavior: { metadataFails: true, noFormats: true } });
    const response = await server.api('/api/media/inspect', { method: 'POST', body: { url: 'https://media.test/x' } });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.downloadable, false);
    assert.deepEqual(response.body.data.formats, []);
    assert.ok(response.body.data.limitations.length > 0);
  });

  it('handles missing metadata fields (null title / duration) without crashing', async () => {
    const server = await start({ behavior: { missingMetadata: true, title: null } });
    const response = await server.api('/api/media/inspect', { method: 'POST', body: { url: 'https://media.test/x' } });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.title, null);
    assert.equal(response.body.data.duration, null);
  });

  it('reports an empty format catalogue honestly and refuses to create a job', async () => {
    const server = await start({ behavior: { noFormats: true } });
    const inspect = await server.api('/api/media/inspect', { method: 'POST', body: { url: 'https://media.test/x' } });
    assert.equal(inspect.body.data.downloadable, false);

    const created = await server.api('/api/jobs', { method: 'POST', body: { url: 'https://media.test/x', formatId: 'stub:x:merge' } });
    assert.equal(created.status, 422);
    assert.equal(created.body.error.code, 'UNSUPPORTED_URL');
  });

  it('keeps the stage and the original cause of an unexpected failure', async () => {
    const server = await start({ behavior: { explode: true } });
    const { job } = await expectFailure(server, { url: 'https://media.test/clip', formatId: 'stub:clip:merge' }, ['INTERNAL_ERROR']);

    // The client gets a generic message plus the stage (no stack, no paths) …
    assert.equal(job.error.message, 'The job failed unexpectedly.');
    assert.equal(job.error.details.reason, 'Error');
    assert.equal(typeof job.error.details.stage, 'string');
    assert.ok(job.error.details.stage.length > 0);
    // … and nothing was reported as produced.
    assert.equal(job.output, null);
    assert.equal(job.verification, null);
  });

  it('fails the job when the provider refuses to expose a media source', async () => {
    const server = await start({ behavior: { forbiddenSource: true } });
    const { job } = await expectFailure(
      server,
      { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
      ['UNSUPPORTED_CAPABILITY', 'INTERNAL_ERROR', 'PROCESSING_FAILED'],
    );
    assert.equal(job.status, 'failed');
  });

  it('fails honestly when YouTube stream discovery is disabled', async () => {
    const server = await start();
    const response = await server.api('/api/media/inspect', {
      method: 'POST',
      body: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
    });
    // No outbound internet in CI/offline environments: the API must fail with a structured,
    // explainable error rather than a fake success.
    assert.ok([200, 422, 502, 504].includes(response.status));
    if (response.status !== 200) {
      assert.equal(response.body.success, false);
      assert.ok(response.body.error.message.length > 10);
    } else {
      assert.deepEqual(response.body.data.formats, []);
      assert.equal(response.body.data.capabilities.download, false);
      assert.ok(response.body.data.limitations.some((note) => /engine|disabled/i.test(note)));
    }
  });
});

describe('SSRF protection in the download path', () => {
  it('blocks a source that resolves to a private address', async () => {
    const server = await start({ env: { ALLOW_PRIVATE_DESTINATIONS: 'false' } });
    const { job } = await expectFailure(
      server,
      { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
      ['BLOCKED_DESTINATION', 'DOWNLOAD_FAILED'],
    );
    // The guard rejects before any socket is opened (private IP, host allowlist or port rule).
    assert.ok(/blocked|private|allowlist|port|rejected/i.test(job.error.message));
  });
});

describe('size limits', () => {
  it('aborts a download that exceeds the configured maximum size', async () => {
    const server = await start({ env: { MAX_FILE_SIZE_BYTES: '4096' } });
    const { job } = await expectFailure(
      server,
      { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
      ['FILE_TOO_LARGE', 'DOWNLOAD_FAILED'],
    );
    assert.ok(job.error.message.length > 0);
  });
});

describe('worker restart', () => {
  it('never reports an interrupted job as completed', async () => {
    const server = await start();
    const { job, accessToken } = server.container.store.create({
      platform: 'stub',
      contentId: 'clip',
      canonicalUrl: 'https://media.test/clip',
      requestedUrl: 'https://media.test/clip',
      formatId: 'stub:clip:merge',
      format: { id: 'stub:clip:merge', kind: 'video+audio', label: 'x', container: 'mp4' },
    });
    server.container.store.setStatus(job.id, 'downloading', { progress: { percent: 45 } });

    const recovered = server.container.worker.recoverStaleJobs();
    assert.equal(recovered, 1);

    const response = await server.api(`/api/jobs/${job.id}`, { headers: { 'x-job-token': accessToken } });
    assert.equal(response.body.data.status, 'failed');
    assert.equal(response.body.data.error.code, 'WORKER_RESTARTED');
    assert.equal(response.body.data.actions.canDownload, false);
  });
});

describe('expired and unknown jobs', () => {
  it('returns a structured 410 for an expired artifact', async () => {
    const server = await start();
    const created = await server.api('/api/jobs', { method: 'POST', body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' } });
    const job = await server.waitForJob(created.body.data.jobId, created.body.data.accessToken);

    server.container.store.update(job.id, { expiresAt: new Date(Date.now() - 5000).toISOString() });
    const response = await fetch(`${server.baseUrl}/api/jobs/${job.id}/download`, {
      headers: { 'x-job-token': created.body.data.accessToken },
    });
    assert.equal(response.status, 410);
    const body = await response.json();
    assert.equal(body.error.code, 'JOB_EXPIRED');
  });
});
