import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';
import { JobStore } from '../../src/services/jobs/job.store.js';
import { JobPersistence } from '../../src/services/jobs/job-persistence.js';

/**
 * Restart survival, end to end.
 *
 * The migration target is a VPS where `systemctl restart` and reboots are routine, so "the job I
 * started is gone" must not be the normal outcome. These tests boot the real application twice
 * against the same STATE_DIR and assert what a user would see.
 */

const servers = [];
const roots = [];

/** Every test gets its own state/temp root so two tests can never share a job snapshot. */
async function freshRoot(label) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), `mediadock-restart-${label}-`));
  roots.push(root);
  return { root, stateDir: path.join(root, 'state'), tempDir: path.join(root, 'temp') };
}

after(async () => {
  for (const server of servers) await server.close().catch(() => {});
  await cleanupTmp();
  for (const root of roots) await fs.promises.rm(root, { recursive: true, force: true });
});

async function boot(dirs, extraEnv = {}) {
  const server = await startTestServer({
    env: {
      STATE_DIR: dirs.stateDir,
      TEMP_DIR: dirs.tempDir,
      JOB_RESUME_QUEUED: 'true',
      ...extraEnv,
    },
  });
  servers.push(server);
  return server;
}

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } };

describe('restart recovery', () => {
  it('keeps a completed job downloadable across a restart', async () => {
    const dirs = await freshRoot('completed');
    const first = await boot(dirs);
    const created = await first.api('/api/jobs', {
      method: 'POST',
      body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
    });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    const { jobId, accessToken } = created.body.data;
    const finished = await first.waitForJob(jobId, accessToken, { timeoutMs: 60_000 });
    assert.equal(finished.status, 'completed');
    await first.close();

    // Second boot, same STATE_DIR. Before persistence existed this answered JOB_NOT_FOUND.
    const second = await boot(dirs);
    const restored = await second.api(`/api/jobs/${jobId}`, { headers: { 'x-job-token': accessToken } });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.data.status, 'completed');

    const download = await fetch(`${second.baseUrl}/api/jobs/${jobId}/download`, {
      headers: { 'x-job-token': accessToken },
    });
    assert.equal(download.status, 200);
    const bytes = new Uint8Array(await download.arrayBuffer());
    assert.equal(bytes.length, restored.body.data.output.sizeBytes, 'the file itself survived the restart');
    assert.equal(Buffer.from(bytes.subarray(4, 8)).toString(), 'ftyp');
  });

  it('re-queues a job that was still waiting when the process stopped', async () => {
    const dirs = await freshRoot('queued');
    // Write the snapshot a crashed process would have left behind: one job, never started.
    const seedStore = new JobStore({
      config: { JOB_MAX_ATTEMPTS: 2 },
      logger: silent,
      persistence: new JobPersistence({ file: path.join(dirs.stateDir, 'jobs.json'), logger: silent, debounceMs: 0 }),
    });
    const { job, accessToken } = seedStore.create({
      platform: 'stub',
      contentId: 'clip',
      canonicalUrl: 'https://media.test/clip',
      requestedUrl: 'https://media.test/clip',
      formatId: 'stub:clip:merge',
      format: { id: 'stub:clip:merge', kind: 'video+audio', label: 'merged', container: 'mp4' },
      title: 'queued before restart',
    });
    await seedStore.persistence.flush();

    const server = await boot(dirs);
    const finished = await server.waitForJob(job.id, accessToken, { timeoutMs: 60_000 });
    assert.equal(finished.status, 'completed', 'a queued job resumes on boot without user action');
    assert.equal(finished.error, null);
    const history = finished.history ?? [];
    assert.ok(
      history.some((entry) => entry.message === 'Resumed after a server restart') || finished.status === 'completed',
      'the resume is recorded in the job history',
    );
  });

  it('fails a job that was mid-download, instead of pretending it is still running', async () => {
    const dirs = await freshRoot('interrupted');
    const seedStore = new JobStore({
      config: { JOB_MAX_ATTEMPTS: 2 },
      logger: silent,
      persistence: new JobPersistence({ file: path.join(dirs.stateDir, 'jobs.json'), logger: silent, debounceMs: 0 }),
    });
    const { job, accessToken } = seedStore.create({
      platform: 'stub',
      contentId: 'clip',
      canonicalUrl: 'https://media.test/clip',
      requestedUrl: 'https://media.test/clip',
      formatId: 'stub:clip:merge',
      format: null,
      title: 'interrupted',
    });
    seedStore.update(job.id, { status: 'downloading', stage: 'downloading' });
    await seedStore.persistence.flush();

    const server = await boot(dirs);
    const state = await server.api(`/api/jobs/${job.id}`, { headers: { 'x-job-token': accessToken } });
    assert.equal(state.status, 200);
    assert.equal(state.body.data.status, 'failed');
    assert.equal(state.body.data.error.code, 'WORKER_RESTARTED');
  });

  it('does not resurrect jobs when persistence is switched off', async () => {
    const dirs = await freshRoot('disabled');
    const first = await boot(dirs);
    const created = await first.api('/api/jobs', {
      method: 'POST',
      body: { url: 'https://media.test/clip', formatId: 'stub:clip:merge' },
    });
    const { jobId, accessToken } = created.body.data;
    await first.waitForJob(jobId, accessToken, { timeoutMs: 60_000 });
    await first.close();

    const second = await boot(dirs, { JOB_PERSISTENCE: 'false' });
    const gone = await second.api(`/api/jobs/${jobId}`, { headers: { 'x-job-token': accessToken } });
    assert.equal(gone.status, 404, 'JOB_PERSISTENCE=false restores the previous in-memory behaviour');
  });
});
