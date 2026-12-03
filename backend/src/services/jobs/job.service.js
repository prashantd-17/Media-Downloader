import fs from 'node:fs';
import path from 'node:path';
import {
  FfmpegUnavailableError,
  ForbiddenError,
  JobCancelledError,
  JobNotCancellableError,
  JobExpiredError,
  JobNotFoundError,
  JobNotReadyError,
  ProcessingError,
  QueueSaturatedError,
  StorageUnavailableError,
  UnsupportedUrlError,
  ValidationError,
  isAppError,
} from '../../utils/errors.js';
import { buildOutputFileName, contentTypeForFile } from '../../utils/file-names.js';
import { buildPlan, describePlan } from '../processing/media-plan.js';
import { STATUS_LABELS, isTerminal, toPublicJob } from './job.store.js';

/**
 * The processing pipeline.
 *
 * Every stage transition is written to the job store and published as an SSE event the moment it
 * happens. Progress values come from measured bytes and real FFmpeg timestamps — never a timer.
 */
export class JobService {
  constructor({ store, queue, events, registry, metadataService, downloadService, ffmpeg, files, config, logger }) {
    this.store = store;
    this.queue = queue;
    this.events = events;
    this.registry = registry;
    this.metadataService = metadataService;
    this.downloadService = downloadService;
    this.ffmpeg = ffmpeg;
    this.files = files;
    this.config = config;
    this.logger = logger;
  }

  /**
   * Creates a job only after the requested format has been confirmed to exist right now.
   * Nothing is queued on the promise of a format that might not be there.
   */
  async createJob({ url, formatId }, { requestId } = {}) {
    if (typeof url !== 'string' || url.trim() === '') {
      throw new ValidationError('A media URL is required.', { field: 'url' });
    }
    if (typeof formatId !== 'string' || formatId.trim() === '') {
      throw new ValidationError('A format id is required. Inspect the media first and choose a format.', { field: 'formatId' });
    }

    const { provider, content, format } = await this.metadataService.resolveFormat(url, formatId);
    const capabilities = provider.getProviderCapabilities();

    if (!capabilities.download) {
      throw new UnsupportedUrlError(`${provider.displayName} downloads are not supported on this deployment.`, {
        platform: provider.platform,
        limitations: capabilities.limitations,
      });
    }
    // Resource ceilings (disabled by default). Refusing a *new* job is always better than letting a
    // running one starve the box: on a 2-OCPU/200 GB free instance, one over-sized queue can fill the
    // disk and take the API down with it.
    await this.#assertResources();

    if (!(await this.ffmpeg.isReady())) {
      throw new FfmpegUnavailableError('Media processing (FFmpeg/FFprobe) is unavailable on this server, so jobs cannot be accepted.');
    }

    const { job, accessToken } = this.store.create({
      platform: provider.platform,
      contentId: content.contentId,
      canonicalUrl: content.canonicalUrl,
      requestedUrl: content.canonicalUrl,
      formatId,
      format: {
        id: format.id,
        kind: format.kind,
        label: format.label,
        container: format.container,
        resolution: format.resolution,
        fileSizeBytes: format.fileSizeBytes,
        hasAudio: format.hasAudio,
        requiresMux: format.requiresMux,
      },
      title: null,
    });

    this.logger?.info?.('job created', { jobId: job.id, platform: job.platform, formatId, requestId });
    this.events.publish(job);

    this.queue.enqueue({
      jobId: job.id,
      run: (signal) => this.#execute(job.id, signal),
    });

    return { job: toPublicJob(this.store.get(job.id)), accessToken };
  }

  async #execute(jobId, queueSignal) {
    const job = this.store.get(jobId);
    if (!job) return;

    // Hard ceiling for the whole job + user cancellation.
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      const error = new ProcessingError('The job exceeded the maximum processing time for this server.', {
        code: 'JOB_TIMEOUT',
        details: { maxDurationMs: this.config.MAX_JOB_DURATION_MS },
      });
      timeoutController.abort(error);
    }, this.config.MAX_JOB_DURATION_MS);
    timer.unref?.();

    const signal = AbortSignal.any([queueSignal, timeoutController.signal]);
    const startedAt = new Date().toISOString();
    this.store.update(jobId, {
      startedAt,
      attempts: job.attempts + 1,
      heartbeatAt: startedAt,
    });

    try {
      // Preparing the job directory is the first thing that touches the outside world; if the disk
      // refuses (permissions, a path that cannot be created, a full volume) say so plainly instead
      // of turning it into an anonymous internal failure.
      let workDir;
      try {
        workDir = await this.files.createJobDir(jobId);
        await this.files.assertSpaceFor(0);
      } catch (error) {
        if (isAppError(error)) throw error;
        this.logger?.error?.('job directory could not be prepared', {
          jobId,
          osCode: error?.code ?? null,
          message: error?.message,
          stack: shortStack(error),
        });
        throw new StorageUnavailableError('Temporary storage could not be prepared for this job.', {
          osCode: error?.code ?? null,
        });
      }

      this.#transition(jobId, 'validating', { message: 'Link checked' });

      const current = this.store.get(jobId);
      const { provider, content, format } = await this.metadataService.resolveFormat(
        current.requestedUrl,
        current.formatId,
        { signal },
      );
      this.#throwIfAborted(jobId, signal);

      this.#transition(jobId, 'inspecting', { message: 'Reading media details' });
      let metadata = null;
      try {
        metadata = await provider.getMetadata(content, { signal });
      } catch (error) {
        this.logger?.warn?.('metadata unavailable during job; continuing with stream plan', {
          jobId,
          message: error.message,
        });
      }
      if (metadata?.title) this.store.update(jobId, { title: metadata.title });

      this.#throwIfAborted(jobId, signal);
      const source = await provider.getAuthorizedMediaSource(content, format);

      this.#transition(jobId, 'downloading', {
        message: 'Downloading',
        progress: { percent: 5 },
      });

      const download = await this.downloadService.fetch({
        source,
        workDir,
        maxBytes: this.config.MAX_FILE_SIZE_BYTES,
        signal,
        onProgress: ({ percent }) => {
          if (percent === null || percent === undefined) return;
          this.#progress(jobId, 5 + Math.min(percent, 100) * 0.55);
        },
      });
      this.#throwIfAborted(jobId, signal);

      this.#transition(jobId, 'processing', {
        message: 'Preparing the file',
        progress: { percent: 62, bytes: download.bytes },
      });

      const { outputPath, plan } = await this.#produceOutput({
        jobId,
        workDir,
        format,
        source,
        download,
        signal,
      });
      this.#throwIfAborted(jobId, signal);

      this.#transition(jobId, 'verifying', { message: 'Checking the finished file', progress: { percent: 92 } });
      const expectVideo = format.kind !== 'audio';
      const expectAudio = format.hasAudio;
      const verification = await this.ffmpeg.verify(outputPath, {
        expectVideo,
        expectAudio,
        expectedDurationSec: metadata?.durationSec ?? null,
        minDurationRatio: 0.9,
      });

      const stat = await fs.promises.stat(outputPath);
      const fileName = buildOutputFileName({
        title: this.store.get(jobId)?.title ?? `${this.store.get(jobId)?.platform ?? 'media'}-${jobId.slice(-6)}`,
        quality: format.resolution?.label ?? format.qualityLabel ?? format.label,
        extension: plan.extension,
      });

      const completedAt = new Date();
      const expiresAt = new Date(completedAt.getTime() + this.config.JOB_TTL_MS).toISOString();

      const updated = this.store.update(jobId, {
        status: 'completed',
        stage: 'completed',
        stageLabel: STATUS_LABELS.completed,
        progress: { percent: 100, bytes: stat.size, totalBytes: stat.size },
        completedAt: completedAt.toISOString(),
        expiresAt,
        error: null,
        verification: {
          passed: true,
          container: verification.container,
          durationSec: verification.durationSec,
          hasVideo: verification.hasVideo,
          hasAudio: verification.hasAudio,
          verifiedAt: verification.verifiedAt,
        },
        output: {
          fileName,
          path: outputPath,
          sizeBytes: stat.size,
          container: plan.container,
          durationSec: verification.durationSec,
          hasAudio: verification.hasAudio,
          hasVideo: verification.hasVideo,
          contentType: contentTypeForFile(outputPath),
        },
      });
      this.store.appendHistory(jobId, { status: 'completed', message: `Ready: ${fileName}` });
      this.events.publish(updated);
      this.logger?.info?.('job completed', {
        jobId,
        platform: updated.platform,
        bytes: stat.size,
        durationSec: verification.durationSec,
        hasAudio: verification.hasAudio,
      });
    } catch (error) {
      await this.#fail(jobId, error);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Turns downloaded artifacts into the final deliverable.
   *
   * The decision of *what* to produce lives in `media-plan`: probe the real streams, then either
   * stream-copy everything (fast, lossless) or convert only the audio when the target container
   * cannot hold the source codec. Video is never re-encoded.
   *
   * @returns {Promise<{ outputPath: string, plan: object }>}
   */
  async #produceOutput({ jobId, workDir, format, download, signal }) {
    const artifacts = download.artifacts;
    const requestedContainer = format.container;

    if (format.kind === 'audio') {
      const input = artifacts.find((entry) => entry.kind === 'audio') ?? artifacts[0];
      if (!input) {
        throw new ProcessingError('We could not find an audio track to save for this media.', { code: 'SOURCE_NO_AUDIO' });
      }
      const probe = await this.ffmpeg.probe(input.path);
      if (!probe.audio) {
        throw new ProcessingError('This media does not contain an audio track.', { code: 'SOURCE_NO_AUDIO' });
      }
      const plan = buildPlan({
        audioCodec: probe.audio.codec,
        requestedContainer: format.audioOutput ?? requestedContainer,
        hasVideo: false,
        hasAudio: true,
      });
      const outputPath = path.join(workDir, `output.${plan.extension}`);
      this.#transition(jobId, 'processing', { message: 'Preparing the audio file', progress: { percent: 68 } });
      this.logger?.info?.('audio plan', { jobId, ...describePlan(plan) });
      await this.ffmpeg.extractAudio({
        input: input.path,
        output: outputPath,
        plan,
        expectedDurationSec: probe.durationSec,
        signal,
        onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 68 + percent * 0.2),
      });
      return { outputPath, plan };
    }

    const videoArtifact = artifacts.find((entry) => entry.kind === 'video') ?? artifacts[0];
    const audioArtifact = artifacts.find((entry) => entry.kind === 'audio') ?? null;
    if (!videoArtifact) {
      throw new ProcessingError('We could not find a downloadable video in this media.', { code: 'SOURCE_NO_VIDEO' });
    }

    const videoProbe = await this.ffmpeg.probe(videoArtifact.path);
    if (!videoProbe.video) {
      // Happens when a source "video" stream is actually audio-only (the Instagram failure mode):
      // fail before producing a file, never after.
      throw new ProcessingError('This media does not contain a video stream to save.', {
        code: 'SOURCE_NO_VIDEO',
        details: { selector: videoArtifact.selector ?? null, container: videoArtifact.container ?? null },
      });
    }

    let audioCodec = null;
    let audioProbe = null;
    if (audioArtifact && format.hasAudio) {
      audioProbe = await this.ffmpeg.probe(audioArtifact.path);
      if (!audioProbe.audio) {
        throw new ProcessingError('The audio stream for this media could not be downloaded.', { code: 'SOURCE_NO_AUDIO' });
      }
      audioCodec = audioProbe.audio.codec;
    } else if (format.hasAudio && videoProbe.audio) {
      audioCodec = videoProbe.audio.codec;
    } else if (format.hasAudio) {
      throw new ProcessingError('This media is missing its audio stream, so the file would play silently.', {
        code: 'SOURCE_NO_AUDIO',
      });
    }

    const plan = buildPlan({
      videoCodec: videoProbe.video.codec,
      audioCodec,
      requestedContainer,
      hasVideo: true,
      hasAudio: format.hasAudio,
    });
    const outputPath = path.join(workDir, `output.${plan.extension}`);
    const expectedDurationSec = videoProbe.durationSec ?? null;

    this.logger?.info?.('output plan', {
      jobId,
      requested: requestedContainer,
      ...describePlan(plan),
      reasons: plan.reasons,
      videoCodec: videoProbe.video.codec,
      audioCodec,
    });

    if (audioArtifact && audioProbe) {
      this.#transition(jobId, 'merging', { message: 'Combining picture and sound', progress: { percent: 82 } });
      await this.ffmpeg.mux({
        video: videoArtifact.path,
        audio: audioArtifact.path,
        output: outputPath,
        plan,
        expectedDurationSec,
        signal,
        onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 82 + percent * 0.1),
      });
      return { outputPath, plan };
    }

    this.#transition(jobId, 'processing', { message: 'Preparing the final file', progress: { percent: 78 } });
    await this.ffmpeg.remux({
      input: videoArtifact.path,
      output: outputPath,
      plan,
      expectedDurationSec,
      signal,
      onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 78 + percent * 0.12),
    });
    return { outputPath, plan };
  }

  async #fail(jobId, error) {
    const job = this.store.get(jobId);
    if (!job) return;
    if (job.status === 'cancelled') return;

    const aborted = error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
    const cancelledByUser = aborted && this.#cancelledJobs.has(jobId);

    if (cancelledByUser) {
      this.#cancelledJobs.delete(jobId);
      const cancelled = this.store.update(jobId, {
        status: 'cancelled',
        stage: 'cancelled',
        stageLabel: STATUS_LABELS.cancelled,
        error: { code: 'JOB_CANCELLED', message: 'Cancelled by the user.' },
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      this.store.appendHistory(jobId, { status: 'cancelled', message: 'Cancelled by the user' });
      this.events.publish(cancelled);
      await this.files.removeJobDir(jobId).catch(() => {});
      this.store.counters.cancelled += 1;
      this.logger?.info?.('job cancelled', { jobId });
      return;
    }

    // Never discard the original error: without it an unexpected failure is undebuggable. The
    // stage is exposed too (the message stays generic) so the UI can say where the job stopped.
    const stage = job.stage ?? job.status ?? 'unknown';
    const appError = isAppError(error)
      ? error
      : new ProcessingError('The job failed unexpectedly.', {
        code: 'INTERNAL_ERROR',
        details: { stage, reason: error?.name ?? 'Error' },
        cause: error,
      });

    const retryable = appError.retryable === true;
    const attempts = job.attempts;

    if (retryable && attempts < job.maxAttempts) {
      const requeued = this.store.update(jobId, {
        status: 'queued',
        stage: 'queued',
        stageLabel: `Retrying (attempt ${attempts + 1} of ${job.maxAttempts})`,
        error: null,
      });
      this.store.appendHistory(jobId, {
        status: 'queued',
        message: `Retrying after: ${appError.message}`,
      });
      this.events.publish(requeued);
      this.logger?.warn?.('job retry scheduled', { jobId, attempts, code: appError.code });
      await this.files.removeJobDir(jobId).catch(() => {});
      setTimeout(() => {
        this.queue.enqueue({ jobId, run: (signal) => this.#execute(jobId, signal) });
      }, 1500).unref?.();
      return;
    }

    const failed = this.store.update(jobId, {
      status: 'failed',
      stage: 'failed',
      stageLabel: STATUS_LABELS.failed,
      error: {
        code: appError.code ?? 'PROCESSING_FAILED',
        message: appError.expose ? appError.message : 'The job failed. The failure was logged with this job id.',
        details: appError.expose ? appError.details ?? null : null,
      },
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    this.store.appendHistory(jobId, { status: 'failed', message: appError.message });
    this.events.publish(failed);
    this.store.counters.failed += 1;
    this.logger?.error?.('job failed', {
      jobId,
      stage,
      code: appError.code,
      message: appError.message,
      details: appError.details,
      cause: appError.cause?.message ?? null,
      causeName: appError.cause?.name ?? null,
      stack: appError.cause ? shortStack(appError.cause) : null,
    });
    // Failed jobs never leave partial media behind.
    await this.files.removeJobDir(jobId).catch(() => {});
  }

  #cancelledJobs = new Set();

  #throwIfAborted(jobId, signal) {
    if (signal.aborted) {
      const reason = signal.reason;
      if (reason?.name === 'AbortError' || this.#cancelledJobs.has(jobId)) throw new JobCancelledError();
      throw reason instanceof Error ? reason : new ProcessingError('The job was aborted.', { code: 'JOB_ABORTED' });
    }
  }

  #progress(jobId, percent) {
    const job = this.store.get(jobId);
    if (!job || isTerminal(job.status)) return;
    if (!Number.isFinite(percent)) return;
    const rounded = Math.max(0, Math.min(99, Math.round(percent * 10) / 10));
    if (rounded <= (job.progress?.percent ?? 0)) return;
    const updated = this.store.update(jobId, { progress: { ...job.progress, percent: rounded } });
    this.events.publish(updated);
  }

  #transition(jobId, status, { message, progress } = {}) {
    const job = this.store.get(jobId);
    if (!job || isTerminal(job.status)) return;
    const updated = this.store.setStatus(jobId, status, {
      progress: progress ? { ...job.progress, ...progress } : undefined,
      message,
    });
    this.events.publish(updated);
  }

  // ---------------------------------------------------------------- queries

  getJobForClient(jobId, accessToken) {
    const job = this.#requireJob(jobId);
    this.#authorize(job, accessToken);
    if (job.expiresAt && Date.parse(job.expiresAt) < Date.now() && isTerminal(job.status)) {
      throw new JobExpiredError(jobId);
    }
    return toPublicJob(job);
  }

  async cancelJob(jobId, accessToken) {
    const job = this.#requireJob(jobId);
    this.#authorize(job, accessToken);
    if (isTerminal(job.status)) {
      // Cancelling is an action on a running job; a finished job is removed by the TTL sweeper.
      throw new JobNotCancellableError(job.status);
    }
    this.#cancelledJobs.add(jobId);
    this.queue.cancel(jobId);
    const updated = this.store.setStatus(jobId, 'cancelled', {
      message: 'Cancellation requested',
      error: { code: 'JOB_CANCELLED', message: 'Cancelled by the user.' },
    });
    this.store.appendHistory(jobId, { status: 'cancelled', message: 'Cancelled by the user' });
    this.store.update(jobId, { expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (updated) this.events.publish(updated);
    await this.files.removeJobDir(jobId).catch(() => {});
    return toPublicJob(this.store.get(jobId));
  }

  async getDownload(jobId, accessToken) {
    const job = this.#requireJob(jobId);
    this.#authorize(job, accessToken);
    if (job.status !== 'completed' || !job.output) {
      throw new JobNotReadyError(job.status);
    }
    if (job.expiresAt && Date.parse(job.expiresAt) < Date.now()) {
      throw new JobExpiredError(jobId);
    }
    const filePath = job.output.path;
    if (!filePath || !fs.existsSync(filePath)) {
      this.logger?.warn?.('download requested for missing artifact', { jobId });
      throw new JobExpiredError(jobId);
    }
    const stat = await fs.promises.stat(filePath);
    if (stat.size === 0) throw new JobExpiredError(jobId);
    return {
      path: filePath,
      fileName: job.output.fileName,
      sizeBytes: stat.size,
      contentType: job.output.contentType ?? contentTypeForFile(filePath),
    };
  }

  /**
   * Re-queues jobs that were still `queued` when the process last stopped (restored from the disk
   * snapshot). Safe to call on every boot: it is idempotent and never touches a job the queue
   * already owns, so a retry timer and a restart cannot produce two workers for one job.
   *
   * @returns {number} jobs enqueued
   */
  resumeQueuedJobs() {
    if (this.config?.JOB_RESUME_QUEUED === false) return 0;
    let resumed = 0;
    for (const job of this.store.listAll()) {
      if (job.status !== 'queued') continue;
      if (this.queue.has(job.id)) continue;
      try {
        this.queue.enqueue({ jobId: job.id, run: (signal) => this.#execute(job.id, signal) });
        this.store.appendHistory(job.id, { status: 'queued', message: 'Resumed after a server restart' });
        this.events.publish(this.store.get(job.id));
        resumed += 1;
      } catch (error) {
        // A saturated queue is not a crash: the job stays `queued` in the store and is picked up by
        // the next restart or rejected cleanly by the client.
        this.logger?.warn?.('queued job could not be resumed', { jobId: job.id, message: error.message });
        break;
      }
    }
    if (resumed > 0) this.logger?.info?.('queued jobs resumed after restart', { resumed });
    return resumed;
  }

  /**
   * Refuses a *new* job when the box is already at its configured ceiling.
   * Both limits are disabled by default (`0`), so behaviour is unchanged unless an operator opts in.
   */
  async #assertResources() {
    const memoryLimit = Number(this.config.WORKER_MEMORY_LIMIT_BYTES ?? 0);
    if (memoryLimit > 0) {
      const rss = process.memoryUsage().rss;
      if (rss >= memoryLimit) {
        this.logger?.warn?.('refusing job: process memory ceiling reached', { rssBytes: rss, limitBytes: memoryLimit });
        throw new QueueSaturatedError({
          reason: 'memory',
          rssBytes: rss,
          limitBytes: memoryLimit,
          retryAfterSeconds: 60,
        });
      }
    }

    const tempLimit = Number(this.config.MAX_TEMP_USAGE_BYTES ?? 0);
    if (tempLimit > 0) {
      const usage = await this.files.totalUsage();
      if (usage.bytes >= tempLimit) {
        this.logger?.warn?.('refusing job: temporary storage ceiling reached', { usedBytes: usage.bytes, limitBytes: tempLimit });
        throw new StorageUnavailableError('The server is holding as much temporary media as it allows right now. Please try again shortly.', {
          usedBytes: usage.bytes,
          limitBytes: tempLimit,
          reason: 'temp-usage-ceiling',
          retryAfterSeconds: 300,
        });
      }
    }
  }

  #requireJob(jobId) {
    const job = this.store.get(jobId);
    if (!job) throw new JobNotFoundError(jobId);
    return job;
  }

  #authorize(job, accessToken) {
    if (!this.store.verifyAccess(job, accessToken)) {
      throw new ForbiddenError('This job belongs to another session.', 'JOB_ACCESS_DENIED');
    }
  }
}

/** First few stack frames, for logs only. Never sent to a client. */
function shortStack(error) {
  const stack = error?.stack;
  if (typeof stack !== 'string') return null;
  return stack.split('\n').slice(0, 6).map((line) => line.trim()).join(' | ');
}
