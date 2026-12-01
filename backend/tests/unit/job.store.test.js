import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JobStore, STATUS_LABELS, isTerminal, toPublicJob } from '../../src/services/jobs/job.store.js';
import { loadConfig } from '../../src/config/env.js';
import { silentLogger } from '../../src/config/logger.js';

const config = loadConfig({ NODE_ENV: 'test', PORT: '8099' });

function makeStore() {
  return new JobStore({ config, logger: silentLogger });
}

function createJob(store) {
  return store.create({
    platform: 'fixture',
    contentId: 'sample-av',
    canonicalUrl: 'https://fixture.local/sample-av',
    requestedUrl: 'https://fixture.local/sample-av',
    formatId: 'fx:sample-av:copy',
    format: { id: 'fx:sample-av:copy', kind: 'video+audio', label: 'Original', container: 'mp4', resolution: { height: 360, label: '360p' } },
  });
}

describe('JobStore', () => {
  it('creates a queued job with a unique id and an access token', () => {
    const store = makeStore();
    const { job, accessToken } = createJob(store);
    assert.match(job.id, /^job_[0-9a-z]+$/);
    assert.equal(job.status, 'queued');
    assert.equal(job.progress.percent, 0);
    assert.ok(accessToken.length >= 16);
    assert.equal(store.get(job.id).id, job.id);
  });

  it('generates distinct ids for successive jobs', () => {
    const store = makeStore();
    const ids = new Set(Array.from({ length: 50 }, () => createJob(store).job.id));
    assert.equal(ids.size, 50);
  });

  it('records status transitions with labels and history', () => {
    const store = makeStore();
    const { job } = createJob(store);
    store.setStatus(job.id, 'downloading', { message: 'Fetching streams', progress: { percent: 42 } });
    const updated = store.get(job.id);
    assert.equal(updated.status, 'downloading');
    assert.equal(updated.stageLabel, STATUS_LABELS.downloading);
    assert.equal(updated.progress.percent, 42);
    assert.ok(updated.history.some((entry) => entry.message === 'Fetching streams'));
  });

  it('caps history so a long job cannot grow without bound', () => {
    const store = makeStore();
    const { job } = createJob(store);
    for (let index = 0; index < 100; index += 1) store.appendHistory(job.id, { status: 'downloading', message: `tick ${index}` });
    assert.equal(store.get(job.id).history.length, 40);
  });

  it('verifies access tokens and rejects wrong, short or empty tokens', () => {
    const store = makeStore();
    const { job, accessToken } = createJob(store);
    assert.equal(store.verifyAccess(store.get(job.id), accessToken), true);
    assert.equal(store.verifyAccess(store.get(job.id), `${accessToken}x`), false);
    assert.equal(store.verifyAccess(store.get(job.id), ''), false);
    assert.equal(store.verifyAccess(store.get(job.id), undefined), false);
    assert.equal(store.verifyAccess(null, accessToken), false);
  });

  it('classifies terminal states', () => {
    assert.equal(isTerminal('completed'), true);
    assert.equal(isTerminal('failed'), true);
    assert.equal(isTerminal('cancelled'), true);
    assert.equal(isTerminal('downloading'), false);
    assert.equal(isTerminal('queued'), false);
  });

  it('updates are immutable snapshots (no accidental mutation of prior reads)', () => {
    const store = makeStore();
    const { job } = createJob(store);
    const before = store.get(job.id);
    store.update(job.id, { title: 'New title' });
    assert.equal(before.title, null);
    assert.equal(store.get(job.id).title, 'New title');
  });

  it('removes jobs and reports stats', () => {
    const store = makeStore();
    const { job } = createJob(store);
    store.setStatus(job.id, 'completed');
    const stats = store.stats();
    assert.equal(stats.total, 1);
    assert.equal(stats.byStatus.completed, 1);
    assert.equal(store.remove(job.id), true);
    assert.equal(store.stats().total, 0);
  });
});

describe('toPublicJob', () => {
  it('never exposes the token hash, internal file paths or the requested raw URL', () => {
    const store = makeStore();
    const { job } = createJob(store);
    store.update(job.id, {
      output: {
        fileName: 'sample.mp4',
        path: '/home/user/Media-Downloader/backend/temp/job_x/output.mp4',
        sizeBytes: 1234,
        container: 'mp4',
        durationSec: 3,
        hasAudio: true,
        hasVideo: true,
      },
      status: 'completed',
      title: 'Title',
    });
    const publicJob = toPublicJob(store.get(job.id));
    const serialized = JSON.stringify(publicJob);
    assert.ok(!serialized.includes('accessTokenHash'));
    assert.ok(!serialized.includes('/home/user'));
    assert.ok(!serialized.includes('secret'));
    assert.equal(publicJob.output.fileName, 'sample.mp4');
    assert.equal(publicJob.output.path, undefined);
    assert.equal(publicJob.actions.canDownload, true);
    assert.equal(publicJob.actions.canCancel, false);
  });

  it('reports cancel-only actions while a job is running', () => {
    const store = makeStore();
    const { job } = createJob(store);
    store.setStatus(job.id, 'downloading');
    const publicJob = toPublicJob(store.get(job.id));
    assert.equal(publicJob.actions.canCancel, true);
    assert.equal(publicJob.actions.canDownload, false);
    assert.equal(toPublicJob(null), null);
  });
});
