import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryQueue } from '../../src/services/jobs/queue.service.js';
import { QueueSaturatedError } from '../../src/utils/errors.js';
import { silentLogger } from '../../src/config/logger.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('MemoryQueue', () => {
  it('runs tasks and reports stats', async () => {
    const queue = new MemoryQueue({ concurrency: 2, logger: silentLogger });
    let ran = 0;
    queue.enqueue({ jobId: 'job_a', run: async () => { ran += 1; } });
    queue.enqueue({ jobId: 'job_b', run: async () => { ran += 1; } });
    await queue.onIdle(5000);
    assert.equal(ran, 2);
    assert.equal(queue.stats().completed, 2);
    assert.equal(queue.stats().active, 0);
  });

  it('respects the concurrency limit', async () => {
    const queue = new MemoryQueue({ concurrency: 2, logger: silentLogger });
    let concurrent = 0;
    let maxConcurrent = 0;
    const task = async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await sleep(30);
      concurrent -= 1;
    };
    for (let index = 0; index < 6; index += 1) queue.enqueue({ jobId: `job_${index}`, run: task });
    await queue.onIdle(10_000);
    assert.equal(maxConcurrent, 2, 'never exceeds the configured concurrency');
    assert.equal(queue.stats().completed, 6);
  });

  it('cancels a queued task before it starts', async () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger });
    let ranSecond = false;
    queue.enqueue({ jobId: 'job_first', run: () => sleep(40) });
    queue.enqueue({ jobId: 'job_second', run: async () => { ranSecond = true; } });
    assert.equal(queue.cancel('job_second'), 'removed');
    await queue.onIdle(5000);
    assert.equal(ranSecond, false);
  });

  it('aborts a running task through its AbortSignal', async () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger });
    let aborted = false;
    queue.enqueue({
      jobId: 'job_run',
      run: (signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(signal.reason);
        }, { once: true });
      }),
    });
    await sleep(20);
    assert.equal(queue.cancel('job_run'), 'aborted');
    await queue.onIdle(5000);
    assert.equal(aborted, true);
  });

  it('returns false when cancelling an unknown job', () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger });
    assert.equal(queue.cancel('job_missing'), false);
  });

  it('refuses work beyond its queue capacity', () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger, maxQueueSize: 1 });
    queue.enqueue({ jobId: 'job_1', run: () => sleep(20) });
    queue.enqueue({ jobId: 'job_2', run: () => sleep(20) });
    assert.throws(() => queue.enqueue({ jobId: 'job_3', run: () => sleep(20) }), QueueSaturatedError);
  });

  it('survives a failing task and keeps processing', async () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger });
    let secondRan = false;
    queue.enqueue({ jobId: 'job_bad', run: async () => { throw new Error('boom'); } });
    queue.enqueue({ jobId: 'job_good', run: async () => { secondRan = true; } });
    await queue.onIdle(5000);
    assert.equal(secondRan, true);
    assert.equal(queue.stats().failed, 1);
    assert.equal(queue.stats().completed, 1);
  });

  it('drains on stop', async () => {
    const queue = new MemoryQueue({ concurrency: 1, logger: silentLogger });
    let finished = false;
    queue.enqueue({ jobId: 'job_slow', run: async () => { await sleep(30); finished = true; } });
    await queue.stop();
    assert.equal(finished, true);
    assert.throws(() => queue.enqueue({ jobId: 'job_after', run: async () => {} }), /stopped/);
  });
});
