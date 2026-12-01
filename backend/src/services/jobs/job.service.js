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
  UnsupportedUrlError,
  ValidationError,
  isAppError,
} from '../../utils/errors.js';
import { buildOutputFileName, contentTypeForFile, extensionFor } from '../../utils/file-names.js';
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
      const workDir = await this.files.createJobDir(jobId);
      await this.files.assertSpaceFor(0);

      this.#transition(jobId, 'validating', { message: 'URL and provider validated' });

      const current = this.store.get(jobId);
      const { provider, content, format } = await this.metadataService.resolveFormat(
        current.requestedUrl,
        current.formatId,
        { signal },
      );
      this.#throwIfAborted(jobId, signal);

      this.#transition(jobId, 'inspecting', { message: 'Resolving metadata and stream plan' });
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
        message: source.transport === 'ytdlp' ? 'Downloading via media engine' : 'Downloading authorized streams',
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
        message: 'Preparing output with FFmpeg',
        progress: { percent: 62, bytes: download.bytes },
      });

      const outputPath = await this.#produceOutput({
        jobId,
        workDir,
        format,
        source,
        download,
        signal,
        title: this.store.get(jobId)?.title,
      });
      this.#throwIfAborted(jobId, signal);

      this.#transition(jobId, 'verifying', { message: 'Verifying container, streams and duration', progress: { percent: 92 } });
      const expectAudio = format.hasAudio;
      const expectVideo = format.kind !== 'audio';
      const probe = await this.ffmpeg.probe(outputPath);
      const verification = await this.ffmpeg.verify(outputPath, {
        expectVideo,
        expectAudio,
        expectedDurationSec: metadata?.durationSec ?? null,
        minDurationRatio: 0.9,
      });

      const stat = await fs.promises.stat(outputPath);
      const fileName = buildOutputFileName({
        title: this.store.get(jobId)?.title ?? `${this.store.get(jobId)?.platform ?? 'media'}-${jobId.slice(-6)}`,
        quality: format.resolution?.label ?? format.label,
        extension: extensionFor(format.container),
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
          container: format.container,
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
   * Turns downloaded artifacts into the final deliverable:
   *  - already-muxed source: remux (stream copy) into the requested container,
   *  - separate video + audio streams: mux with FFmpeg (sync preserved by stream copy),
   *  - audio-only selected: extract/transcode to the requested audio container.
   */
  async #produceOutput({ jobId, workDir, format, source, download, signal, title }) {
    const artifacts = download.artifacts;
    const container = format.container;
    const extension = extensionFor(container);
    const outputPath = path.join(workDir, `output${extension}`);
    const expectedDurationSec = null;

    if (format.kind === 'audio') {
      const input = artifacts[0]?.path;
      if (!input) throw new ProcessingError('No media stream was downloaded to convert to audio.');
      this.#transition(jobId, 'processing', { message: 'Extracting audio track', progress: { percent: 68 } });
      await this.ffmpeg.extractAudio({
        input,
        output: outputPath,
        sourceAudioCodec: format.audioCodec,
        expectedDurationSec,
        signal,
        onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 68 + percent * 0.2),
      });
      return outputPath;
    }

    const videoArtifact = artifacts.find((entry) => entry.kind === 'video') ?? artifacts[0];
    const audioArtifact = artifacts.find((entry) => entry.kind === 'audio');

    if (download.alreadyMuxed || !audioArtifact) {
      // Single file already contains everything we need: remux without re-encoding.
      this.#transition(jobId, 'processing', { message: 'Remuxing container (stream copy)', progress: { percent: 70 } });
      await this.ffmpeg.remux({
        input: videoArtifact.path,
        output: outputPath,
        container,
        expectedDurationSec,
        signal,
        onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 70 + percent * 0.2),
      });
      return outputPath;
    }

    if (!format.hasAudio) {
      // Explicitly video-only: keep it video-only and say so in the job record.
      this.store.appendHistory(jobId, { status: 'processing', message: 'Selected format has no audio stream (video-only).' });
      await this.ffmpeg.remux({
        input: videoArtifact.path,
        output: outputPath,
        container,
        expectedDurationSec,
        signal,
        onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 70 + percent * 0.2),
      });
      return outputPath;
    }

    this.#transition(jobId, 'merging', { message: 'Muxing video and audio streams', progress: { percent: 82 } });
    await this.ffmpeg.mux({
      video: videoArtifact.path,
      audio: audioArtifact.path,
      output: outputPath,
      container,
      expectedDurationSec,
      signal,
      onProgress: ({ percent }) => percent !== null && this.#progress(jobId, 82 + percent * 0.1),
    });
    return outputPath;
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

    const appError = isAppError(error)
      ? error
      : new ProcessingError('The job failed unexpectedly.', { code: 'INTERNAL_ERROR' });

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
      code: appError.code,
      message: appError.message,
      details: appError.details,
      cause: appError.cause?.message,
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
