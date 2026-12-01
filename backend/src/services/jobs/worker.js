import { STATUS_LABELS, isTerminal } from './job.store.js';

/**
 * Worker supervisor for the embedded job runner.
 *
 * Responsibilities:
 *  - heartbeat so /api/health can prove the processing loop is alive,
 *  - startup recovery: any job left in a non-terminal state is failed honestly
 *    ("lost after a worker restart"), never silently reported as completed,
 *  - drives the periodic cleanup sweep.
 */
export class Worker {
  constructor({ queue, store, cleanup, logger, config }) {
    this.queue = queue;
    this.store = store;
    this.cleanup = cleanup;
    this.logger = logger;
    this.config = config;
    this.running = false;
    this.heartbeatTimer = null;
    this.lastHeartbeatAt = null;
    this.startedAt = null;
    this.recoveredJobs = 0;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.startedAt = new Date().toISOString();
    this.recoveredJobs = this.recoverStaleJobs();

    this.heartbeatTimer = setInterval(() => {
      this.lastHeartbeatAt = new Date().toISOString();
    }, this.config.WORKER_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
    this.lastHeartbeatAt = this.startedAt;

    this.cleanup?.start();
    this.logger?.info?.('worker started', {
      concurrency: this.config.JOB_CONCURRENCY,
      recoveredJobs: this.recoveredJobs,
    });
  }

  /**
   * Any non-terminal job found at boot cannot be trusted: the process that owned it is gone and
   * no progress will ever arrive for it. Mark it failed with an explicit, user-visible reason.
   */
  recoverStaleJobs() {
    let recovered = 0;
    for (const job of this.store.listAll()) {
      if (isTerminal(job.status)) continue;
      this.store.update(job.id, {
        status: 'failed',
        stage: 'failed',
        stageLabel: STATUS_LABELS.failed,
        error: {
          code: 'WORKER_RESTARTED',
          message: 'The worker restarted while this job was running, so it was not completed. Please start the job again.',
        },
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
      this.store.appendHistory(job.id, { status: 'failed', message: 'Worker restarted before completion' });
      recovered += 1;
    }
    return recovered;
  }

  status() {
    const heartbeatAgeMs = this.lastHeartbeatAt ? Date.now() - Date.parse(this.lastHeartbeatAt) : null;
    const healthy = this.running && heartbeatAgeMs !== null && heartbeatAgeMs < this.config.WORKER_HEARTBEAT_MS * 6;
    return {
      running: this.running,
      healthy,
      startedAt: this.startedAt,
      lastHeartbeatAt: this.lastHeartbeatAt,
      heartbeatAgeMs,
      recoveredJobs: this.recoveredJobs,
      queue: this.queue.stats(),
      cleanup: this.cleanup?.status() ?? null,
    };
  }

  async stop() {
    this.running = false;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.cleanup?.stop();
    await this.queue.stop();
    this.logger?.info?.('worker stopped');
  }
}
