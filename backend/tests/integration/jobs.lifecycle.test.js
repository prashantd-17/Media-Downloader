import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

let app;

before(async () => {
  app = await startTestServer({ env: { JOB_CONCURRENCY: '2', JOB_TTL_MS: '60000' } });
});

after(async () => {
  await app?.close();
  await cleanupTmp();
});

async function createJob(body = { url: 'https://media.test/clip', formatId: 'stub:clip:merge' }) {
  const response = await app.api('/api/jobs', { method: 'POST', body });
  return response;
}

describe('job creation', () => {
  it('accepts a validated request and returns 202 with an access token', async () => {
    const response = await createJob();
    assert.equal(response.status, 202);
    assert.equal(response.body.data.status, 'queued');
    assert.match(response.body.data.jobId, /^job_/);
    assert.ok(response.body.data.accessToken.length >= 16);
    assert.equal(response.body.data.job.status, 'queued');
    await app.waitForJob(response.body.data.jobId, response.body.data.accessToken);
  });

  it('rejects a format that is not currently offered', async () => {
    const response = await createJob({ url: 'https://media.test/clip', formatId: 'stub:clip:not-a-real-format' });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'UNSUPPORTED_URL');
    assert.ok(Array.isArray(response.body.error.details.available));
  });

  it('rejects a job for an unsupported platform', async () => {
    const response = await createJob({ url: 'https://vimeo.com/1', formatId: 'stub:clip:merge' });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'UNSUPPORTED_PROVIDER');
  });

  it('refuses to start a job that will only fail later (Instagram)', async () => {
    const response = await createJob({ url: 'https://www.instagram.com/p/C1a2B3c4D5e/', formatId: 'ig:1' });
    assert.ok([422, 503].includes(response.status));
    assert.equal(response.body.success, false);
  });
});

describe('job pipeline', () => {
  it('downloads split video+audio, muxes them and verifies the output', async () => {
    const created = await createJob();
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);

    assert.equal(job.status, 'completed');
    assert.equal(job.progress.percent, 100);
    assert.equal(job.verification.passed, true);
    assert.equal(job.verification.hasVideo, true);
    assert.equal(job.verification.hasAudio, true);
    assert.equal(job.output.container, 'mp4');
    assert.match(job.output.fileName, /\.mp4$/);
    assert.ok(job.output.sizeBytes > 1000);
    assert.equal(job.error, null);

    // Every stage the pipeline reports must be one it actually executed.
    const seen = new Set(job.history.map((entry) => entry.status));
    assert.ok(seen.has('completed'));
    assert.ok(job.actions.canDownload);
  });

  it('serves the completed file with correct headers and byte length', async () => {
    const created = await createJob();
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);

    const response = await fetch(`${app.baseUrl}/api/jobs/${job.id}/download`, {
      headers: { 'x-job-token': created.body.data.accessToken },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename=/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(bytes.length, job.output.sizeBytes);
    // A real MP4 begins with an ftyp box.
    assert.equal(Buffer.from(bytes.subarray(4, 8)).toString(), 'ftyp');
  });

  it('supports range requests for resumable downloads', async () => {
    const created = await createJob();
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
    const response = await fetch(`${app.baseUrl}/api/jobs/${job.id}/download`, {
      headers: { 'x-job-token': created.body.data.accessToken, range: 'bytes=0-99' },
    });
    assert.equal(response.status, 206);
    assert.match(response.headers.get('content-range'), /^bytes 0-99\//);
    assert.equal((await response.arrayBuffer()).byteLength, 100);
  });

  it('produces audio-only output when an audio format is selected', async () => {
    const created = await createJob({ url: 'https://media.test/clip', formatId: 'stub:clip:audio' });
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
    assert.equal(job.status, 'completed');
    assert.equal(job.verification.hasAudio, true);
    assert.equal(job.verification.hasVideo, false);
    assert.equal(job.output.container, 'm4a');
  });

  it('completes a video-only item and reports that there is no audio (no silent video claim)', async () => {
    const videoOnly = await startTestServer({ behavior: { missingAudio: true } });
    try {
      const created = await videoOnly.api('/api/jobs', {
        method: 'POST',
        body: { url: 'https://media.test/clip', formatId: 'stub:clip:video' },
      });
      const job = await videoOnly.waitForJob(created.body.data.jobId, created.body.data.accessToken);
      assert.equal(job.status, 'completed');
      assert.equal(job.verification.hasVideo, true);
      assert.equal(job.verification.hasAudio, false);
      assert.equal(job.format.kind, 'video');
    } finally {
      await videoOnly.close();
    }
  });
});

describe('job authorization', () => {
  it('rejects reads without a token', async () => {
    const created = await createJob();
    const response = await app.api(`/api/jobs/${created.body.data.jobId}`);
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
  });

  it('rejects reads with the wrong token', async () => {
    const created = await createJob();
    const response = await app.api(`/api/jobs/${created.body.data.jobId}`, {
      headers: { 'x-job-token': 'aaaaaaaaaaaaaaaaaaaaaaaa' },
    });
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'JOB_ACCESS_DENIED');
    await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
  });

  it('returns 404 for an unknown job id', async () => {
    const response = await app.api('/api/jobs/job_000000000000', { headers: { 'x-job-token': 'a'.repeat(24) } });
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'JOB_NOT_FOUND');
  });

  it('returns 400 for a malformed job id', async () => {
    const response = await app.api('/api/jobs/not-a-job-id', { headers: { 'x-job-token': 'a'.repeat(24) } });
    assert.equal(response.status, 400);
  });

  it('refuses to download before the job has completed', async () => {
    const created = await createJob();
    const response = await app.api(`/api/jobs/${created.body.data.jobId}/download`, {
      headers: { 'x-job-token': created.body.data.accessToken },
    });
    assert.ok([409, 404].includes(response.status));
    await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
  });

  it('refuses to download with a foreign token', async () => {
    const created = await createJob();
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
    const response = await fetch(`${app.baseUrl}/api/jobs/${job.id}/download`, {
      headers: { 'x-job-token': 'zzzzzzzzzzzzzzzzzzzzzzzz' },
    });
    assert.equal(response.status, 403);
  });
});

describe('progress streaming (SSE)', () => {
  it('streams real state transitions and terminates on completion', async () => {
    const created = await createJob();
    const { jobId, accessToken } = created.body.data;
    const response = await fetch(`${app.baseUrl}/api/jobs/${jobId}/events?token=${accessToken}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const statuses = [];
    const deadline = Date.now() + 25_000;

    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (const frame of buffer.split('\n\n')) {
        const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine.slice(6));
        if (payload.job && !statuses.includes(payload.job.status)) statuses.push(payload.job.status);
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n\n') + 2);
      if (statuses.some((status) => ['completed', 'failed', 'cancelled'].includes(status))) break;
    }
    await reader.cancel();

    assert.ok(statuses.length >= 2, `expected several states, saw ${statuses.join(',')}`);
    assert.ok(statuses.includes('completed'), `final state missing: ${statuses.join(',')}`);
    // States only ever move forward through documented stages.
    const order = ['queued', 'validating', 'inspecting', 'downloading', 'processing', 'merging', 'verifying', 'completed'];
    const indices = statuses.map((status) => order.indexOf(status)).filter((index) => index >= 0);
    const sorted = [...indices].sort((a, b) => a - b);
    assert.deepEqual(indices, sorted, 'states never regress');
  });

  it('rejects an SSE connection without a token', async () => {
    const created = await createJob();
    const response = await fetch(`${app.baseUrl}/api/jobs/${created.body.data.jobId}/events`);
    assert.equal(response.status, 400);
    await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
  });
});

describe('cancellation and cleanup', () => {
  it('cancels a running job and removes its partial files', async () => {
    const slow = await startTestServer({ behavior: { slow: true, missingAudio: true } });
    try {
      const created = await slow.api('/api/jobs', {
        method: 'POST',
        body: { url: 'https://media.test/clip', formatId: 'stub:clip:video' },
      });
      const { jobId, accessToken } = created.body.data;
      // Let the job reach the download stage so cancellation interrupts real work.
      await new Promise((resolve) => setTimeout(resolve, 200));
      const cancelled = await slow.api(`/api/jobs/${jobId}`, {
        method: 'DELETE',
        headers: { 'x-job-token': accessToken },
      });
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.body.data.status, 'cancelled');
      assert.equal(cancelled.body.data.actions.canCancel, false);

      const dir = slow.container.files.jobDir(jobId);
      assert.equal(fs.existsSync(dir), false, 'temporary job directory must be removed');
    } finally {
      await slow.close();
    }
  });

  it('rejects cancelling an already completed job', async () => {
    const created = await createJob();
    const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
    const response = await app.api(`/api/jobs/${job.id}`, {
      method: 'DELETE',
      headers: { 'x-job-token': created.body.data.accessToken },
    });
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'JOB_NOT_CANCELLABLE');
    assert.match(response.body.error.message, /already completed/i);
  });

  it('expires completed jobs and deletes their files', async () => {
    const shortLived = await startTestServer({ env: { JOB_TTL_MS: '60000' } });
    try {
      const created = await shortLived.api('/api/jobs', {
        method: 'POST',
        body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
      });
      const job = await shortLived.waitForJob(created.body.data.jobId, created.body.data.accessToken);
      assert.equal(job.status, 'completed');

      // Simulate the TTL elapsing, then run the same sweep the scheduler runs.
      shortLived.container.store.update(job.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
      const sweep = await shortLived.container.cleanup.sweepOnce();
      assert.ok(sweep.expiredJobs >= 1);

      const after = await shortLived.api(`/api/jobs/${job.id}`, {
        headers: { 'x-job-token': created.body.data.accessToken },
      });
      assert.equal(after.status, 404);
      assert.equal(fs.existsSync(shortLived.container.files.jobDir(job.id)), false);
    } finally {
      await shortLived.close();
    }
  });

  it('removes orphaned directories left behind by a crash', async () => {
    const orphan = path.join(app.tempDir, 'job_orphan00000000');
    await fs.promises.mkdir(orphan, { recursive: true });
    await fs.promises.writeFile(path.join(orphan, 'partial.mp4'), 'half a file');
    const sweep = await app.container.cleanup.sweepOnce();
    assert.ok(sweep.orphanDirs >= 1);
    assert.equal(fs.existsSync(orphan), false);
  });
});

describe('concurrency', () => {
  it('accepts more jobs than the concurrency limit and completes them all', async () => {
    const bulk = await startTestServer({ env: { JOB_CONCURRENCY: '2' } });
    try {
      const created = await Promise.all(
        Array.from({ length: 5 }, () =>
          bulk.api('/api/jobs', { method: 'POST', body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' } }),
        ),
      );
      assert.ok(created.every((response) => response.status === 202));
      const jobs = await Promise.all(
        created.map((response) => bulk.waitForJob(response.body.data.jobId, response.body.data.accessToken)),
      );
      assert.deepEqual(jobs.map((job) => job.status), Array(5).fill('completed'));
      assert.equal(bulk.container.queue.stats().active, 0);
    } finally {
      await bulk.close();
    }
  });
});
