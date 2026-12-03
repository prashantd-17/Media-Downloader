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
  /**
   * @param {{ queue: any, store: any, cleanup: any, logger: any, config: any,
   *           onStarted?: () => (number|Promise<number>) }} options
   *   `onStarted` runs once recovery is done — the container uses it to re-queue jobs that were
   *   still waiting. Living here (rather than in `server.js`) means every entrypoint, including
   *   the integration test harness, gets the same boot sequence.
   */
  constructor({ queue, store, cleanup, logger, config, onStarted = null }) {
    this.queue = queue;
    this.store = store;
    this.cleanup = cleanup;
    this.logger = logger;
    this.config = config;
    this.onStarted = onStarted;
    this.running = false;
    this.heartbeatTimer = null;
    this.lastHeartbeatAt = null;
    this.startedAt = null;
    this.recoveredJobs = 0;
    // Jobs that were `queued` when the previous process stopped (found by recoverStaleJobs) and the
    // subset actually handed back to the queue (reported by onStarted). They differ only if the queue
    // refused the work or resume is disabled — worth seeing in `status()` rather than hiding.
    this.pendingFromPreviousRun = 0;
    this.requeuedJobs = 0;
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
    if (this.onStarted) {
      try {
        // The hook returns how many jobs were handed back to the queue (0 when disabled).
        this.requeuedJobs = Number(await this.onStarted()) || 0;
      } catch (error) {
        // A failed resume must not prevent the API from serving requests.
        this.logger?.error?.('queued jobs could not be resumed', { message: error.message });
      }
    }
    this.logger?.info?.('worker started', {
      concurrency: this.config.JOB_CONCURRENCY,
      recoveredJobs: this.recoveredJobs,
      requeuedJobs: this.requeuedJobs,
    });
  }

  /**
   * Jobs left non-terminal by a restart.
   *
   * A `queued` job never started: no child process existed, so re-queueing it is safe and is what
   * the user expects ("I clicked download, the box rebooted, it downloaded"). Anything further along
   * had a yt-dlp/FFmpeg child that died with the process — resuming it would mean guessing, so it is
   * failed with an explicit reason instead, exactly as before persistence existed.
   *
   * @returns {number} jobs marked failed
   */
  recoverStaleJobs() {
    let recovered = 0;
    const resumeQueued = this.config?.JOB_RESUME_QUEUED !== false;
    for (const job of this.store.listAll()) {
      if (isTerminal(job.status)) continue;
      if (resumeQueued && job.status === 'queued') {
        this.pendingFromPreviousRun += 1;
        continue;
      }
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
      pendingFromPreviousRun: this.pendingFromPreviousRun,
      requeuedJobs: this.requeuedJobs,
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
