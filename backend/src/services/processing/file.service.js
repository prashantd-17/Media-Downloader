import fs from 'node:fs';
import path from 'node:path';
import { StorageUnavailableError } from '../../utils/errors.js';
import { resolveInside } from '../../utils/file-names.js';

/**
 * Temporary storage. Every job gets a directory inside a single configured root, and all paths
 * are resolved through `resolveInside` so a job id can never address anything outside it.
 */
export class FileService {
  constructor({ config, logger }) {
    this.root = config.TEMP_DIR;
    this.logger = logger;
    this.minFreeBytes = config.STORAGE_MIN_FREE_BYTES;
    this.ready = false;
  }

  /** Creates the root and proves it is writable + has usable free space. */
  async ensureReady() {
    try {
      await fs.promises.mkdir(this.root, { recursive: true });
      const probeFile = resolveInside(this.root, `.write-probe-${process.pid}`);
      await fs.promises.writeFile(probeFile, 'ok');
      await fs.promises.rm(probeFile, { force: true });
      this.ready = true;
      return { ready: true, root: this.root };
    } catch (error) {
      this.ready = false;
      throw new StorageUnavailableError('Temporary storage is not writable.', {
        reason: error.code ?? error.message,
      });
    }
  }

  async stats() {
    try {
      const stat = await fs.promises.statfs(this.root);
      const freeBytes = stat.bavail * stat.bsize;
      return {
        ready: this.ready,
        root: this.root,
        freeBytes,
        totalBytes: stat.blocks * stat.bsize,
        meetsMinimum: freeBytes >= this.minFreeBytes,
        minFreeBytes: this.minFreeBytes,
      };
    } catch (error) {
      return { ready: false, root: this.root, freeBytes: 0, error: error.code ?? error.message };
    }
  }

  /**
   * Total bytes currently used by job directories (plus how many there are).
   *
   * Used as a configurable ceiling before accepting a new job. It walks the job directories rather
   * than trusting a counter: a crashed process, a manual copy or an orphaned directory would all
   * make a counter drift, and this is a hard resource limit, not a statistic.
   */
  async totalUsage() {
    let bytes = 0;
    let jobCount = 0;
    for (const dirName of await this.listJobDirs()) {
      jobCount += 1;
      bytes += await this.jobDirSize(dirName).catch(() => 0);
    }
    return { bytes, jobCount };
  }

  async assertSpaceFor(bytes) {
    const stats = await this.stats();
    if (!stats.meetsMinimum) {
      throw new StorageUnavailableError('Temporary storage is below the configured free-space threshold.', {
        freeBytes: stats.freeBytes,
        minFreeBytes: this.minFreeBytes,
      });
    }
    if (bytes && stats.freeBytes < bytes * 1.2) {
      throw new StorageUnavailableError('Not enough temporary disk space for this media.', {
        requiredBytes: Math.round(bytes * 1.2),
        freeBytes: stats.freeBytes,
      });
    }
  }

  jobDir(jobId) {
    return resolveInside(this.root, jobId);
  }

  async createJobDir(jobId) {
    const dir = this.jobDir(jobId);
    await fs.promises.mkdir(dir, { recursive: true });
    return dir;
  }

  async jobDirSize(jobId) {
    const dir = this.jobDir(jobId);
    let total = 0;
    try {
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const stat = await fs.promises.stat(path.join(dir, entry.name));
        total += stat.size;
      }
    } catch {
      return 0;
    }
    return total;
  }

  async removeJobDir(jobId) {
    const dir = this.jobDir(jobId);
    await fs.promises.rm(dir, { recursive: true, force: true });
  }

  async listJobDirs() {
    try {
      const entries = await fs.promises.readdir(this.root, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory() && entry.name.startsWith('job_')).map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  async statFile(jobId, fileName) {
    const target = resolveInside(this.jobDir(jobId), path.basename(fileName));
    const stat = await fs.promises.stat(target);
    return { path: target, size: stat.size, modifiedAt: stat.mtime.toISOString() };
  }

  filePath(jobId, fileName) {
    return resolveInside(this.jobDir(jobId), path.basename(fileName));
  }
}
