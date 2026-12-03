import { QueueSaturatedError } from '../../utils/errors.js';

/**
 * In-process job queue with bounded concurrency, cancellation and graceful drain.
 *
 * This is the local/MVP driver. It is intentionally the only driver implemented: a Redis/BullMQ
 * driver would let jobs run on a separate worker process, but it cannot be verified in this
 * repository's test environment, so it is documented as the scale-out path instead of being
 * shipped half-working. See docs/DEPLOYMENT.md ("Scaling beyond a single instance").
 */
export class MemoryQueue {
  driver = 'memory';
  constructor({ concurrency = 2, logger, maxQueueSize = 200 }) {
    this.concurrency = concurrency;
    this.logger = logger;
    this.maxQueueSize = maxQueueSize;
    this.pending = [];
    this.running = new Map(); // jobId -> AbortController
    this.stats_ = { enqueued: 0, started: 0, completed: 0, failed: 0, cancelled: 0 };
    this.idleResolvers = [];
    this.stopped = false;
  }

  enqueue({ jobId, run }) {
    if (this.stopped) throw new Error('Queue is stopped');
    if (this.pending.length >= this.maxQueueSize) {
      throw new QueueSaturatedError({ queued: this.pending.length, limit: this.maxQueueSize });
    }
    const controller = new AbortController();
    this.pending.push({ jobId, run, controller, signal: controller.signal, enqueuedAt: Date.now() });
    this.stats_.enqueued += 1;
    this.#drain();
    return { position: this.pending.length, signal: controller.signal };
  }

  /** True when the queue already owns this job (pending or running). */
  has(jobId) {
    return this.running.has(jobId) || this.pending.some((entry) => entry.jobId === jobId);
  }

  cancel(jobId) {
    const pendingIndex = this.pending.findIndex((entry) => entry.jobId === jobId);
    if (pendingIndex >= 0) {
      this.pending.splice(pendingIndex, 1);
      this.stats_.cancelled += 1;
      return 'removed';
    }
    const controller = this.running.get(jobId);
    if (controller) {
      const error = new Error('Cancelled by the user');
      error.name = 'AbortError';
      controller.abort(error);
      this.stats_.cancelled += 1;
      return 'aborted';
    }
    return false;
  }

  #drain() {
    while (this.running.size < this.concurrency && this.pending.length > 0) {
      const entry = this.pending.shift();
      // The controller created in enqueue() is the one the job observes, so cancellation can
      // abort a running task (killing yt-dlp/ffmpeg/HTTP streams) rather than only dropping it.
      this.running.set(entry.jobId, entry.controller);
      this.stats_.started += 1;
      queueMicrotask(async () => {
        try {
          await entry.run(entry.signal);
          this.stats_.completed += 1;
        } catch (error) {
          this.stats_.failed += 1;
          this.logger?.debug?.('queue task failed', { jobId: entry.jobId, message: error?.message });
        } finally {
          this.running.delete(entry.jobId);
          this.#drain();
          if (this.running.size === 0 && this.pending.length === 0) {
            this.idleResolvers.splice(0).forEach((resolve) => resolve());
          }
        }
      });
    }
  }

  stats() {
    return {
      driver: this.driver,
      concurrency: this.concurrency,
      active: this.running.size,
      queued: this.pending.length,
      ...this.stats_,
    };
  }

  activeJobIds() {
    return [...this.running.keys()];
  }

  /** Resolves when the queue has no pending or running work (used by tests and shutdown). */
  onIdle(timeoutMs = 30_000) {
    if (this.running.size === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      this.idleResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async stop({ cancelPending = true } = {}) {
    this.stopped = true;
    if (cancelPending) {
      for (const entry of this.pending) this.cancel(entry.jobId);
    }
    await this.onIdle(10_000);
  }
}
