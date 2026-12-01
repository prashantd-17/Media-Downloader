import { createHash, randomBytes } from 'node:crypto';
import { createJobId, safeEqual } from '../../utils/ids.js';

/** Canonical job lifecycle. Terminal states never transition again. */
export const JOB_STATUSES = Object.freeze([
  'queued',
  'validating',
  'inspecting',
  'downloading',
  'processing',
  'merging',
  'verifying',
  'completed',
  'failed',
  'cancelled',
]);

export const TERMINAL_STATUSES = Object.freeze(['completed', 'failed', 'cancelled']);

export const STATUS_LABELS = Object.freeze({
  queued: 'Waiting to start',
  validating: 'Checking the link',
  inspecting: 'Reading media details',
  downloading: 'Downloading',
  processing: 'Preparing the file',
  merging: 'Combining picture and sound',
  verifying: 'Checking the finished file',
  completed: 'Ready',
  failed: 'Something went wrong',
  cancelled: 'Cancelled',
});

export function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/**
 * In-memory job store.
 *
 * Deliberate design note: this store does not survive a process restart, and it never claims to.
 * A restart therefore loses jobs, and clients receive JOB_NOT_FOUND rather than a false
 * "completed". Scaling beyond one process requires a shared store (see docs/DEPLOYMENT.md).
 */
export class JobStore {
  constructor({ config, logger, clock = () => Date.now() }) {
    /** @type {Map<string, any>} */
    this.jobs = new Map();
    this.config = config;
    this.logger = logger;
    this.clock = clock;
    this.counters = { created: 0, completed: 0, failed: 0, cancelled: 0 };
  }

  create(input) {
    const now = new Date(this.clock());
    const accessToken = input.accessToken ?? randomBytes(24).toString('base64url');
    const job = {
      id: createJobId(),
      status: 'queued',
      stage: 'queued',
      stageLabel: STATUS_LABELS.queued,
      progress: { percent: 0, bytes: null, totalBytes: null },
      platform: input.platform,
      contentId: input.contentId,
      canonicalUrl: input.canonicalUrl,
      requestedUrl: input.requestedUrl,
      title: input.title ?? null,
      formatId: input.formatId,
      format: input.format ?? null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      startedAt: null,
      completedAt: null,
      expiresAt: null,
      attempts: 0,
      maxAttempts: this.config.JOB_MAX_ATTEMPTS,
      error: null,
      verification: null,
      output: null,
      accessTokenHash: hashToken(accessToken),
      history: [{ at: now.toISOString(), status: 'queued', message: 'Job accepted' }],
      heartbeatAt: now.toISOString(),
    };
    this.jobs.set(job.id, job);
    this.counters.created += 1;
    return { job, accessToken };
  }

  get(jobId) {
    return this.jobs.get(jobId) ?? null;
  }

  require(jobId) {
    const job = this.jobs.get(jobId);
    return job ?? null;
  }

  update(jobId, patch) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const next = { ...job, ...patch, updatedAt: new Date(this.clock()).toISOString() };
    this.jobs.set(jobId, next);
    return next;
  }

  appendHistory(jobId, entry) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const history = [...job.history, { at: new Date(this.clock()).toISOString(), ...entry }].slice(-40);
    return this.update(jobId, { history });
  }

  setStatus(jobId, status, { stage, stageLabel, message, progress, error } = {}) {
    const patch = {
      status,
      stage: stage ?? status,
      stageLabel: stageLabel ?? STATUS_LABELS[status] ?? status,
    };
    if (progress) patch.progress = { ...(this.jobs.get(jobId)?.progress ?? {}), ...progress };
    if (error !== undefined) patch.error = error;

    const job = this.update(jobId, patch);
    if (!job) return null;
    if (message) this.appendHistory(jobId, { status, message });
    return this.jobs.get(jobId);
  }

  remove(jobId) {
    return this.jobs.delete(jobId);
  }

  listAll() {
    return [...this.jobs.values()];
  }

  /** Job ids whose access token matches the presented one. */
  verifyAccess(job, presentedToken) {
    if (!job || typeof presentedToken !== 'string' || presentedToken.length < 16) return false;
    return safeEqual(job.accessTokenHash, hashToken(presentedToken));
  }

  stats() {
    const byStatus = {};
    for (const job of this.jobs.values()) {
      byStatus[job.status] = (byStatus[job.status] ?? 0) + 1;
    }
    return { total: this.jobs.size, byStatus, counters: { ...this.counters } };
  }
}

/** Public projection — never leaks internal paths, tokens, or raw provider payloads. */
export function toPublicJob(job) {
  if (!job) return null;
  const terminal = isTerminal(job.status);
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    stageLabel: job.stageLabel,
    statusLabel: STATUS_LABELS[job.status] ?? job.status,
    progress: {
      percent: job.progress?.percent ?? 0,
      bytes: job.progress?.bytes ?? null,
      totalBytes: job.progress?.totalBytes ?? null,
    },
    platform: job.platform,
    title: job.title,
    formatId: job.formatId,
    format: job.format
      ? {
        id: job.format.id,
        kind: job.format.kind,
        label: job.format.label,
        container: job.format.container,
        resolution: job.format.resolution ?? null,
        fileSizeBytes: job.format.fileSizeBytes ?? null,
      }
      : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    expiresAt: job.expiresAt,
    attempts: job.attempts,
    error: job.error,
    verification: job.verification,
    output: job.output
      ? {
        fileName: job.output.fileName,
        sizeBytes: job.output.sizeBytes,
        container: job.output.container,
        durationSec: job.output.durationSec ?? null,
        hasAudio: job.output.hasAudio ?? null,
        hasVideo: job.output.hasVideo ?? null,
      }
      : null,
    actions: {
      canCancel: !terminal,
      canDownload: job.status === 'completed' && Boolean(job.output),
    },
    history: job.history.slice(-10).map((entry) => ({ at: entry.at, status: entry.status, message: entry.message })),
  };
}
