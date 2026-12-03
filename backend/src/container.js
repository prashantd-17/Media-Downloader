import { createLogger } from './config/logger.js';
import { configureSsrfPolicy } from './utils/ssrf.js';
import { FfmpegService } from './services/processing/ffmpeg.service.js';
import { FileService } from './services/processing/file.service.js';
import { DownloadService } from './services/processing/download.service.js';
import { CleanupService } from './services/processing/cleanup.service.js';
import { YtDlpService } from './services/processing/ytdlp.service.js';
import { ProviderRegistry } from './services/media/provider.registry.js';
import { YouTubeProvider } from './services/media/youtube.provider.js';
import { InstagramProvider } from './services/media/instagram.provider.js';
import { FixtureProvider } from './services/media/fixture.provider.js';
import { MetadataService } from './services/media/metadata.service.js';
import { JobStore } from './services/jobs/job.store.js';
import { JobPersistence } from './services/jobs/job-persistence.js';
import { JobEvents } from './services/jobs/events.service.js';
import { MemoryQueue } from './services/jobs/queue.service.js';
import { JobService } from './services/jobs/job.service.js';
import { Worker } from './services/jobs/worker.js';

/**
 * Composition root. Everything is constructed explicitly and injected; there is no hidden global
 * state apart from the SSRF policy (set once, here).
 */
export async function createContainer(config, { logger = createLogger({ level: config.LOG_LEVEL }) } = {}) {
  configureSsrfPolicy({ allowPrivateDestinations: config.ALLOW_PRIVATE_DESTINATIONS });

  const log = logger.child({ version: config.SERVICE_VERSION, env: config.NODE_ENV });

  const ffmpeg = new FfmpegService({ config, logger: log });
  const files = new FileService({ config, logger: log });
  const ytdlp = new YtDlpService({
    binaryPath: config.YTDLP_PATH,
    enabled: config.ENABLE_YTDLP,
    ffmpegPath: config.FFMPEG_PATH ?? null,
    jsRuntimes: config.YTDLP_JS_RUNTIMES,
    logger: log,
    timeoutMs: config.INSPECT_TIMEOUT_MS,
    extractorRetries: config.YTDLP_EXTRACTOR_RETRIES,
    retry: {
      maxAttempts: config.YTDLP_MAX_ATTEMPTS,
      baseMs: config.YTDLP_RETRY_BASE_MS,
      maxMs: config.YTDLP_RETRY_MAX_MS,
    },
  });

  // Health probes run at boot so a misconfigured deployment fails visibly and early.
  await ffmpeg.checkAvailability();
  let storageError = null;
  try {
    await files.ensureReady();
  } catch (error) {
    storageError = error;
    log.error('temporary storage unavailable at startup', { message: error.message, details: error.details });
  }
  const engineStatus = await ytdlp.status();

  // yt-dlp needs a JavaScript runtime to solve the platform player challenges. It degrades
  // silently when none is available (YouTube then yields no usable formats), so make the state
  // visible in the deploy log instead of discovering it from a vague user-facing error.
  if (engineStatus.available) {
    const runtimes = await ytdlp.probeJsRuntimes().catch(() => []);
    const unavailable = runtimes.filter((runtime) => !runtime.available);
    if (unavailable.length > 0) {
      log.warn('yt-dlp JavaScript runtime unavailable — player challenges cannot be solved', {
        runtimes,
        hint: 'Install the runtime or set YTDLP_JS_RUNTIMES to one that exists (default: node).',
      });
    } else if (runtimes.length > 0) {
      log.info('yt-dlp JavaScript runtimes ready', {
        runtimes: runtimes.map((runtime) => `${runtime.name} ${runtime.version ?? ''}`.trim()),
      });
    }
  }

  // Providers need to know which audio encoders exist so the catalogue never offers MP3 on an
  // FFmpeg build without libmp3lame, etc.
  const encoderInfo = () => ffmpeg.availableEncoders();

  const registry = new ProviderRegistry({ logger: log });
  registry.register(new YouTubeProvider({ config, logger: log, ytdlp, encoders: encoderInfo }));
  registry.register(new InstagramProvider({ config, logger: log, ytdlp, encoders: encoderInfo }));
  if (config.ENABLE_FIXTURE_PROVIDER) {
    registry.register(new FixtureProvider({ config, logger: log, ffmpeg }));
  }

  // Durable job state: one JSON snapshot in STATE_DIR. Enabled by default because it removes the
  // "restart = my job disappeared" failure mode; JOB_PERSISTENCE=false restores pure in-memory
  // behaviour for anyone who wants it (tests construct JobStore directly and are unaffected).
  const persistence = config.JOB_PERSISTENCE
    ? new JobPersistence({ file: config.JOB_STATE_FILE, logger: log })
    : null;
  const store = new JobStore({ config, logger: log, persistence });
  if (persistence) {
    const restored = await persistence.load();
    const hydrated = store.hydrate(restored.records);
    if (hydrated > 0 || restored.savedAt) {
      log.info('job state restored', {
        file: config.JOB_STATE_FILE,
        restored: hydrated,
        savedAt: restored.savedAt,
      });
    }
  }
  const events = new JobEvents({ logger: log });
  const queue = new MemoryQueue({ concurrency: config.JOB_CONCURRENCY, logger: log });
  const metadataService = new MetadataService({ registry, config, logger: log });
  const downloadService = new DownloadService({ config, logger: log, ytdlp });
  const jobService = new JobService({
    store,
    queue,
    events,
    registry,
    metadataService,
    downloadService,
    ffmpeg,
    files,
    config,
    logger: log,
  });
  const cleanup = new CleanupService({ store, files, logger: log, config });
  const worker = new Worker({
    queue,
    store,
    cleanup,
    logger: log,
    config,
    // Boot order matters: recovery has already failed interrupted jobs by the time this runs, so
    // only jobs that genuinely never started are handed back to the queue.
    onStarted: () => jobService.resumeQueuedJobs(),
  });

  return {
    config,
    logger: log,
    startedAt: Date.now(),
    ffmpeg,
    files,
    ytdlp,
    registry,
    store,
    events,
    queue,
    metadataService,
    downloadService,
    jobService,
    cleanup,
    worker,
    persistence,
    storageError,
  };
}
