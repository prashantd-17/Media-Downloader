import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { JobPersistence, JOB_STATE_VERSION } from '../../src/services/jobs/job-persistence.js';
import { JobStore, toPublicJob } from '../../src/services/jobs/job.store.js';
import { Worker } from '../../src/services/jobs/worker.js';

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } };
const baseConfig = { JOB_MAX_ATTEMPTS: 2, JOB_TTL_MS: 60_000, WORKER_HEARTBEAT_MS: 1_000, JOB_RESUME_QUEUED: true };

let dir;
before(async () => {
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediadock-state-'));
});
after(async () => {
  if (dir) await fs.promises.rm(dir, { recursive: true, force: true });
});

function makeStore({ file, debounceMs = 0 } = {}) {
  const persistence = file ? new JobPersistence({ file, logger: silent, debounceMs }) : null;
  const store = new JobStore({ config: baseConfig, logger: silent, persistence });
  return { store, persistence };
}

/** A finished job record as it appears on disk. */
function seedJob(store, overrides = {}) {
  const { job } = store.create({
    platform: 'youtube',
    contentId: 'abc12345678',
    canonicalUrl: 'https://www.youtube.com/watch?v=abc12345678',
    requestedUrl: 'https://www.youtube.com/watch?v=abc12345678',
    formatId: 'yt:18',
    format: { id: 'yt:18', kind: 'video+audio', label: '360p', container: 'mp4' },
    title: 'Fixture',
  });
  if (Object.keys(overrides).length > 0) store.update(job.id, overrides);
  return store.get(job.id);
}

describe('job persistence', () => {
  it('round-trips jobs through a restart, keeping them downloadable', async () => {
    const file = path.join(dir, 'roundtrip', 'jobs.json');
    const first = makeStore({ file });
    const job = seedJob(first.store, { status: 'completed', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await first.persistence.flush();

    const second = makeStore({ file });
    const loaded = await second.persistence.load();
    assert.equal(loaded.recovered, true);
    assert.equal(loaded.records.length, 1);
    assert.equal(second.store.hydrate(loaded.records), 1);

    const restored = second.store.get(job.id);
    assert.equal(restored.status, 'completed');
    assert.equal(restored.accessTokenHash, job.accessTokenHash, 'the token hash survives, the token never was on disk');
    assert.equal(JSON.stringify(restored).includes('accessToken"'), false, 'no plaintext token is ever written');
    assert.equal(toPublicJob(restored).id, job.id);
  });

  it('writes atomically: a temp file never survives a successful write', async () => {
    const file = path.join(dir, 'atomic', 'jobs.json');
    const { store, persistence } = makeStore({ file });
    seedJob(store);
    await persistence.flush();
    assert.ok(fs.existsSync(file));
    const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(snapshot.version, JOB_STATE_VERSION);
    assert.ok(snapshot.savedAt);
  });

  it('creates the state file with restrictive permissions', async () => {
    const file = path.join(dir, 'perms', 'jobs.json');
    const { store, persistence } = makeStore({ file });
    seedJob(store);
    await persistence.flush();
    const mode = fs.statSync(file).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0600, got ${mode.toString(8)}`);
  });

  it('drops expired records instead of advertising a download that cannot exist', async () => {
    const file = path.join(dir, 'expired', 'jobs.json');
    const first = makeStore({ file });
    const expired = seedJob(first.store, { status: 'completed', expiresAt: new Date(Date.now() - 1_000).toISOString() });
    const live = seedJob(first.store, { status: 'completed', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await first.persistence.flush();

    const second = makeStore({ file });
    const { records } = await second.persistence.load();
    assert.deepEqual(records.map((record) => record.id), [live.id]);
    assert.equal(records.some((record) => record.id === expired.id), false);
  });

  it('serializes concurrent saves: the file is always one complete, valid snapshot', async () => {
    // Regression: two overlapping flushes used to share a temp file and rename over each other, which
    // could leave an empty or truncated snapshot that the next boot read as "all jobs vanished".
    const file = path.join(dir, 'concurrent', 'jobs.json');
    const { store, persistence } = makeStore({ file });

    const jobs = [];
    for (let i = 0; i < 15; i += 1) {
      jobs.push(seedJob(store, { status: 'completed', expiresAt: new Date(Date.now() + 60_000).toISOString() }));
      if (i % 3 === 0) void persistence.flush(); // deliberately overlapping, not awaited
    }
    await persistence.flush();

    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(snapshot.version, JOB_STATE_VERSION);
    assert.equal(snapshot.jobs.length, jobs.length, 'every job is in the snapshot');

    const reloaded = makeStore({ file });
    const { records } = await reloaded.persistence.load();
    assert.equal(records.length, jobs.length);
    assert.deepEqual(records.map((r) => r.id), jobs.map((j) => j.id));
    assert.deepEqual(
      fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')),
      [],
      'no temp file is left behind',
    );
  });

  it('quarantines a corrupt snapshot and starts empty rather than crashing', async () => {
    const file = path.join(dir, 'corrupt', 'jobs.json');
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, '{ this is not json');

    const { persistence } = makeStore({ file });
    const loaded = await persistence.load();
    assert.deepEqual(loaded.records, []);
    assert.equal(loaded.recovered, false);
    assert.equal(fs.existsSync(file), false, 'the bad file was moved aside, not deleted');
    const quarantined = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.corrupt-'));
    assert.equal(quarantined.length, 1);
  });

  it('refuses a snapshot written by another schema version', async () => {
    const file = path.join(dir, 'version', 'jobs.json');
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, JSON.stringify({ version: 99, jobs: [{ id: 'x' }] }));
    const { persistence } = makeStore({ file });
    const loaded = await persistence.load();
    assert.deepEqual(loaded.records, []);
    assert.equal(fs.existsSync(file), false);
  });

  it('is a no-op when no file is configured', async () => {
    const { store, persistence } = makeStore({});
    assert.equal(persistence, null);
    seedJob(store);
    assert.equal(store.stats().total, 1, 'the store still works in pure in-memory mode');
  });

  it('debounces bursts into one write', async () => {
    const file = path.join(dir, 'debounce', 'jobs.json');
    const { store, persistence } = makeStore({ file, debounceMs: 30 });
    const job = seedJob(store);
    for (let index = 1; index <= 20; index += 1) {
      store.update(job.id, { progress: { percent: index } });
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.jobs[0].progress.percent, 20, 'the last state wins');
  });
});

describe('restart recovery', () => {
  it('re-queues jobs that never started and fails the ones that did', () => {
    const { store } = makeStore({});
    const queued = seedJob(store, { status: 'queued' });
    const downloading = seedJob(store, { status: 'downloading' });
    const done = seedJob(store, { status: 'completed' });

    const worker = new Worker({ queue: { stop: async () => {}, stats: () => ({}) }, store, cleanup: null, logger: silent, config: baseConfig });
    const failed = worker.recoverStaleJobs();

    assert.equal(failed, 1, 'only the interrupted job is failed');
    assert.equal(store.get(queued.id).status, 'queued', 'a job that never started is safe to run');
    assert.equal(store.get(downloading.id).status, 'failed');
    assert.equal(store.get(downloading.id).error.code, 'WORKER_RESTARTED');
    assert.equal(store.get(done.id).status, 'completed');
  });

  it('fails queued jobs too when JOB_RESUME_QUEUED=false', () => {
    const { store } = makeStore({});
    const queued = seedJob(store, { status: 'queued' });
    const worker = new Worker({
      queue: { stop: async () => {}, stats: () => ({}) },
      store,
      cleanup: null,
      logger: silent,
      config: { ...baseConfig, JOB_RESUME_QUEUED: false },
    });
    assert.equal(worker.recoverStaleJobs(), 1);
    assert.equal(store.get(queued.id).error.code, 'WORKER_RESTARTED');
  });

  it('resumeQueuedJobs only enqueues what the queue does not already own', async () => {
    const { JobService } = await import('../../src/services/jobs/job.service.js');
    const { store } = makeStore({});
    const a = seedJob(store, { status: 'queued' });
    const b = seedJob(store, { status: 'queued' });
    const busy = seedJob(store, { status: 'queued' });

    const enqueued = [];
    const queue = {
      has: (jobId) => jobId === busy.id,
      enqueue: ({ jobId }) => {
        enqueued.push(jobId);
        return { position: 1 };
      },
    };
    const jobService = new JobService({
      store,
      queue,
      events: { publish() {} },
      registry: {},
      metadataService: {},
      downloadService: {},
      ffmpeg: {},
      files: {},
      config: baseConfig,
      logger: silent,
    });

    assert.equal(jobService.resumeQueuedJobs(), 2);
    assert.deepEqual(enqueued.sort(), [a.id, b.id].sort());
    assert.equal(store.get(a.id).history.at(-1).message, 'Resumed after a server restart');
  });
});
