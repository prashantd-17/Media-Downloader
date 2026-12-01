/**
 * Removes expired job artifacts and orphaned directories.
 *
 * Guarantees relied on by the job pipeline:
 *  - finished jobs are deleted after JOB_TTL_MS,
 *  - failed/cancelled jobs are deleted immediately after reporting the error,
 *  - directories with no live job record (e.g. after a crash) are swept on start and periodically.
 */
export class CleanupService {
  constructor({ store, files, logger, config }) {
    this.store = store;
    this.files = files;
    this.logger = logger;
    this.config = config;
    this.timer = null;
    this.running = false;
    this.lastRunAt = null;
    this.lastSweep = { expiredJobs: 0, orphanDirs: 0, errors: 0 };
  }

  async sweepOnce({ now = Date.now() } = {}) {
    if (this.running) return this.lastSweep;
    this.running = true;
    const result = { expiredJobs: 0, orphanDirs: 0, errors: 0 };
    try {
      for (const job of this.store.listAll()) {
        const reference = job.expiresAt ? Date.parse(job.expiresAt) : null;
        const isTerminal = ['completed', 'failed', 'cancelled'].includes(job.status);
        if (isTerminal && reference && reference <= now) {
          try {
            await this.files.removeJobDir(job.id);
            this.store.remove(job.id);
            result.expiredJobs += 1;
          } catch (error) {
            result.errors += 1;
            this.logger?.warn?.('failed to delete expired job artifacts', { jobId: job.id, message: error.message });
          }
        }
      }

      const knownDirs = new Set(this.store.listAll().map((job) => job.id));
      for (const dirName of await this.files.listJobDirs()) {
        if (knownDirs.has(dirName)) continue;
        try {
          await this.files.removeJobDir(dirName);
          result.orphanDirs += 1;
          this.logger?.info?.('removed orphaned job directory', { dir: dirName });
        } catch (error) {
          result.errors += 1;
          this.logger?.warn?.('failed to remove orphaned job directory', { dir: dirName, message: error.message });
        }
      }

      this.lastRunAt = new Date().toISOString();
      this.lastSweep = result;
      return result;
    } finally {
      this.running = false;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.sweepOnce().catch((error) => {
        this.logger?.error?.('cleanup sweep failed', { message: error.message });
      });
    }, this.config.CLEANUP_INTERVAL_MS);
    this.timer.unref?.();
    this.logger?.info?.('cleanup scheduler started', { intervalMs: this.config.CLEANUP_INTERVAL_MS });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status() {
    return {
      running: Boolean(this.timer),
      lastRunAt: this.lastRunAt,
      lastSweep: this.lastSweep,
      ttlMs: this.config.JOB_TTL_MS,
    };
  }
}
