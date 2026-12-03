import fs from 'node:fs';
import path from 'node:path';

/**
 * Durable job state without a database.
 *
 * Why this exists: `JobStore` is a `Map`, so before this file a restart (redeploy, `systemctl
 * restart`, OOM kill, VPS reboot) erased every job. Clients then got `JOB_NOT_FOUND` — honest, but
 * useless — and a job that was still `queued` was lost even though nothing had started.
 *
 * What it does: writes the job records as one JSON document into `STATE_DIR`, atomically
 * (temp file + rename, so a crash mid-write can never leave a half-written snapshot), debounced so
 * a chatty progress stream does not fsync on every update.
 *
 * What it deliberately is not: a queue, a lock, or a database. It does not try to resume a job that
 * was mid-FFmpeg — that job's child processes are gone and the worker reports `WORKER_RESTARTED`
 * exactly as it did before. Only `queued` jobs (nothing started) are re-queued at boot.
 *
 * The snapshot contains the same records the in-memory store holds, including hashed access tokens
 * (never plaintext) and internal file paths. The file is created with mode 0600 inside a 0700
 * directory for that reason.
 */
export const JOB_STATE_VERSION = 1;

export class JobPersistence {
  #file;
  #logger;
  #debounceMs;
  #maxJobs;
  #timer = null;
  #pending = null;
  #chain = Promise.resolve();
  #writeSeq = 0;
  #closed = false;

  /**
   * @param {{ file: string, logger?: any, debounceMs?: number, maxJobs?: number }} options
   */
  constructor({ file, logger = null, debounceMs = 200, maxJobs = 500 }) {
    this.#file = file;
    this.#logger = logger;
    this.#debounceMs = debounceMs;
    this.#maxJobs = maxJobs;
  }

  get enabled() {
    return Boolean(this.#file);
  }

  get file() {
    return this.#file;
  }

  /**
   * Reads the snapshot. A missing file is normal (first boot). A corrupt file is moved aside — never
   * deleted, never fatal — so an operator can inspect it and the service still starts.
   *
   * @returns {Promise<{ records: any[], savedAt: string|null, recovered: boolean }>}
   */
  async load() {
    if (!this.#file) return { records: [], savedAt: null, recovered: false };
    let raw;
    try {
      raw = await fs.promises.readFile(this.#file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.#logger?.warn?.('job state could not be read; starting empty', {
          file: this.#file,
          reason: error.code ?? error.message,
        });
      }
      return { records: [], savedAt: null, recovered: false };
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.#quarantine('unparseable');
      return { records: [], savedAt: null, recovered: false };
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.jobs)) {
      await this.#quarantine('unexpected-shape');
      return { records: [], savedAt: null, recovered: false };
    }
    if (Number(parsed.version) !== JOB_STATE_VERSION) {
      // A future/older snapshot is not guessed at: keep it for inspection and start clean rather
      // than hydrating fields whose meaning may have changed.
      await this.#quarantine(`version-${parsed.version}`);
      return { records: [], savedAt: null, recovered: false };
    }

    const now = Date.now();
    const records = parsed.jobs.filter((job) => isUsableRecord(job, now));
    const dropped = parsed.jobs.length - records.length;
    if (dropped > 0) {
      this.#logger?.info?.('job state restored partially', {
        file: this.#file,
        restored: records.length,
        dropped,
        hint: 'Records without an id/status, or whose TTL had already expired, are not restored.',
      });
    }
    return { records, savedAt: parsed.savedAt ?? null, recovered: true };
  }

  /**
   * Debounced save. Safe to call on every mutation.
   *
   * `immediate` skips the debounce window — used for terminal transitions (completed/failed/
   * cancelled), where the record is what the client is about to be told and a crash two seconds
   * later must not roll the job back into "queued".
   */
  save(records, { immediate = false } = {}) {
    if (!this.#file || this.#closed) return;
    this.#pending = records;
    if (immediate) {
      if (this.#timer) {
        clearTimeout(this.#timer);
        this.#timer = null;
      }
      void this.flush();
      return;
    }
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, this.#debounceMs);
    this.#timer.unref?.();
  }

  /**
   * Writes immediately, draining everything that is queued.
   *
   * Serialized through one promise chain: two flushes must never interleave into one snapshot (they
   * would share a temp file and rename over each other), and a flush with nothing pending must never
   * write an empty file over good data — that would look exactly like "all jobs vanished" to the next
   * boot. Callers may fire and forget; `await flush()` when the result must be on disk.
   */
  async flush() {
    if (!this.#file || this.#closed) return;
    this.#chain = this.#chain.then(
      () => this.#drain(),
      () => this.#drain(),
    );
    return this.#chain;
  }

  async #drain() {
    while (this.#pending) {
      const records = this.#pending;
      this.#pending = null;
      await this.#write(records);
    }
  }

  async close() {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    await this.flush();
    this.#closed = true;
  }

  async #write(records) {
    const snapshot = {
      version: JOB_STATE_VERSION,
      savedAt: new Date().toISOString(),
      jobs: records.slice(-this.#maxJobs),
    };
    const directory = path.dirname(this.#file);
    // Unique per write as well as per process: a stale temp file from a killed run must never be
    // renamed into place by a later write.
    this.#writeSeq += 1;
    const temporary = `${this.#file}.${process.pid}.${this.#writeSeq}.tmp`;
    try {
      await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await fs.promises.open(temporary, 'w', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(snapshot)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      // rename() is atomic within a filesystem: readers see either the old file or the new one.
      await fs.promises.rename(temporary, this.#file);
    } catch (error) {
      await fs.promises.rm(temporary, { force: true }).catch(() => {});
      this.#logger?.warn?.('job state could not be written', {
        file: this.#file,
        reason: error.code ?? error.message,
      });
    }
  }

  async #quarantine(reason) {
    const target = `${this.#file}.corrupt-${Date.now()}`;
    try {
      await fs.promises.rename(this.#file, target);
    } catch {
      // If it cannot be moved aside it is still not fatal: we simply start empty.
    }
    this.#logger?.warn?.('job state file was unusable and has been moved aside', { file: this.#file, keptAs: target, reason });
  }
}

function isUsableRecord(job, now) {
  if (!job || typeof job !== 'object') return false;
  if (typeof job.id !== 'string' || job.id.length === 0) return false;
  if (typeof job.status !== 'string') return false;
  if (typeof job.accessTokenHash !== 'string' || job.accessTokenHash.length === 0) return false;
  // An expired job's files are gone; restoring the record would advertise a download that cannot exist.
  if (job.expiresAt) {
    const expiry = Date.parse(job.expiresAt);
    if (Number.isFinite(expiry) && expiry <= now) return false;
  }
  return true;
}
