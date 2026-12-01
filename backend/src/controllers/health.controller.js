import { sendSuccess } from '../utils/api-response.js';
import { buildCapabilityReport } from '../services/media/capabilities.service.js';

/**
 * Health & capability report.
 *
 * `status` is honest: `ok` only when storage and media tooling are usable, `degraded` when the API
 * is up but some capability is missing (which is exactly what a metadata-only deployment looks
 * like), `down` when the process cannot serve requests at all.
 */
export function createHealthController({ config, ffmpeg, files, worker, registry, store, ytdlp, startedAt }) {
  const buildReport = async () => {
    const [media, storage, engine] = await Promise.all([
      ffmpeg.checkAvailability().catch((error) => ({
        ffmpeg: { available: false, reason: error.message },
        ffprobe: { available: false, reason: error.message },
      })),
      files.stats().catch((error) => ({ ready: false, error: error.message })),
      ytdlp.status().catch((error) => ({ available: false, reason: error.message })),
    ]);

    const workerStatus = worker.status();
    const providers = registry.capabilities();
    const storageReady = storage.ready === true && storage.meetsMinimum !== false;
    const mediaReady = media.ffmpeg?.available === true && media.ffprobe?.available === true;

    let status = 'ok';
    if (!storageReady) status = 'down';
    else if (!mediaReady || !workerStatus.healthy) status = 'degraded';

    // The capability report is what the UI and operators read: it distinguishes "the binary exists"
    // from "a download will succeed", which a bare tool check cannot.
    const capabilities = buildCapabilityReport({
      config,
      media,
      engine: { enabled: config.ENABLE_YTDLP === true, ...engine },
      providers,
      storage,
      worker: workerStatus,
    });

    return {
      status,
      service: 'mediadock-api',
      version: config.SERVICE_VERSION,
      environment: config.NODE_ENV,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      timestamp: new Date().toISOString(),
      checks: {
        api: { status: 'ok' },
        worker: workerStatus,
        ffmpeg: media.ffmpeg,
        ffprobe: media.ffprobe,
        storage: {
          ready: storage.ready,
          freeBytes: storage.freeBytes ?? null,
          minFreeBytes: storage.minFreeBytes ?? config.STORAGE_MIN_FREE_BYTES,
          meetsMinimum: storage.meetsMinimum ?? null,
        },
        mediaEngine: {
          enabled: config.ENABLE_YTDLP,
          available: engine.available === true,
          version: engine.version ?? null,
          reason: engine.reason ?? null,
        },
      },
      providers,
      capabilities,
      downloadAvailable: capabilities.downloadAvailable,
      limits: {
        maxFileSizeBytes: config.MAX_FILE_SIZE_BYTES,
        maxJobDurationMs: config.MAX_JOB_DURATION_MS,
        jobTtlMs: config.JOB_TTL_MS,
        concurrency: config.JOB_CONCURRENCY,
      },
      jobs: store.stats(),
    };
  };

  return {
    /** Liveness + capability report. Always 200 so a platform health check can read the detail. */
    async getHealth(_req, res) {
      sendSuccess(res, await buildReport());
    },

    /** Readiness probe: 503 unless the pipeline can actually accept a job. */
    async getReadiness(_req, res) {
      const report = await buildReport();
      const ready = report.status === 'ok';
      res.status(ready ? 200 : 503).json({ success: ready, data: { ...report, ready } });
    },
  };
}
