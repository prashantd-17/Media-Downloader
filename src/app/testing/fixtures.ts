import { MediaFormat } from '../models/format.model';
import { MediaInspection, ProviderCapabilities } from '../models/media.model';
import { HealthReport } from '../models/health.model';
import { CreateJobResponse, Job } from '../models/job.model';

/** Builders for typed test data — keeps specs readable and honest about the API shape. */

export function mediaFormat(overrides: Partial<MediaFormat> = {}): MediaFormat {
  return {
    id: 'yt:137+bestaudio',
    kind: 'video+audio',
    container: 'mp4',
    label: '1080p · MP4 · h264 · muxed',
    resolution: { width: 1920, height: 1080, label: '1080p' },
    videoCodec: 'h264',
    audioCodec: 'aac',
    fps: 30,
    bitrateKbps: 2500,
    fileSizeBytes: 104_857_600,
    fileSizeIsEstimate: true,
    hasAudio: true,
    downloadable: true,
    requiresMux: true,
    qualityRank: 1080000,
    notes: ['Video and audio are delivered as separate streams and are muxed server-side with FFmpeg.'],
    ...overrides,
  };
}

export function audioFormat(overrides: Partial<MediaFormat> = {}): MediaFormat {
  return mediaFormat({
    id: 'yt:140',
    kind: 'audio',
    container: 'm4a',
    label: '128 kbps · M4A · aac',
    resolution: { width: null, height: null, label: null },
    videoCodec: null,
    audioCodec: 'aac',
    fps: null,
    bitrateKbps: 128,
    fileSizeBytes: 4_194_304,
    fileSizeIsEstimate: false,
    hasAudio: true,
    requiresMux: false,
    qualityRank: 128,
    notes: [],
    ...overrides,
  });
}

export function capabilities(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    platform: 'youtube',
    displayName: 'YouTube',
    enabled: true,
    metadata: true,
    metadataSource: 'youtube-oembed',
    formatDiscovery: true,
    download: true,
    audioOnly: true,
    merge: true,
    limitations: ['DRM-protected content is never accessed.'],
    ...overrides,
  };
}

export function inspection(overrides: Partial<MediaInspection> = {}): MediaInspection {
  const formats = overrides.formats ?? [mediaFormat(), mediaFormat({ id: 'yt:18', resolution: { width: 640, height: 360, label: '360p' }, requiresMux: false, fileSizeBytes: 12_000_000 })];
  const audioOptions = overrides.audioOptions ?? [audioFormat()];
  return {
    platform: 'youtube',
    platformLabel: 'YouTube',
    contentId: 'aqz-KE-bpKQ',
    kind: 'video',
    canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    title: 'Example media title',
    author: 'Example channel',
    thumbnail: 'https://i.ytimg.com/vi/aqz-KE-bpKQ/hqdefault.jpg',
    duration: 372,
    description: null,
    publishedAt: null,
    metadataSource: 'youtube-oembed',
    formats,
    audioOptions,
    formatSummary: {
      videoCount: formats.length,
      audioCount: audioOptions.length,
      hasDownloadable: true,
      maxHeight: 1080,
      audioOnlyAvailable: true,
    },
    capabilities: { ...capabilities(), canCreateJob: true },
    limitations: ['Stream discovery requires the media engine.'],
    downloadable: true,
    metadataError: null,
    inspectedAt: new Date('2026-01-01T00:00:00Z').toISOString(),
    ...overrides,
  };
}

export function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job_abc123def456',
    status: 'downloading',
    stage: 'downloading',
    stageLabel: 'Downloading from source',
    statusLabel: 'Downloading from source',
    progress: { percent: 42, bytes: 12_000, totalBytes: 48_000 },
    platform: 'youtube',
    title: 'Example media title',
    formatId: 'yt:137+bestaudio',
    format: {
      id: 'yt:137+bestaudio',
      kind: 'video+audio',
      label: '1080p · muxed',
      container: 'mp4',
      resolution: { width: 1920, height: 1080, label: '1080p' },
      fileSizeBytes: 104_857_600,
    },
    createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
    updatedAt: new Date('2026-01-01T00:00:10Z').toISOString(),
    startedAt: new Date('2026-01-01T00:00:01Z').toISOString(),
    completedAt: null,
    expiresAt: null,
    attempts: 1,
    error: null,
    verification: null,
    output: null,
    actions: { canCancel: true, canDownload: false },
    history: [{ at: new Date('2026-01-01T00:00:01Z').toISOString(), status: 'downloading', message: 'Downloading' }],
    ...overrides,
  };
}

export function completedJob(overrides: Partial<Job> = {}): Job {
  return job({
    status: 'completed',
    stage: 'completed',
    stageLabel: 'Ready',
    statusLabel: 'Ready',
    progress: { percent: 100, bytes: 104_857_600, totalBytes: 104_857_600 },
    completedAt: new Date('2026-01-01T00:01:00Z').toISOString(),
    expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
    verification: {
      passed: true,
      container: 'mp4',
      durationSec: 372,
      hasVideo: true,
      hasAudio: true,
      verifiedAt: new Date('2026-01-01T00:01:00Z').toISOString(),
    },
    output: {
      fileName: 'Example media title [1080p].mp4',
      sizeBytes: 104_857_600,
      container: 'mp4',
      durationSec: 372,
      hasAudio: true,
      hasVideo: true,
    },
    actions: { canCancel: false, canDownload: true },
    ...overrides,
  });
}

export function createJobResponse(overrides: Partial<CreateJobResponse> = {}): CreateJobResponse {
  return {
    jobId: 'job_abc123def456',
    status: 'queued',
    accessToken: 'test-access-token-1234567890',
    job: job({ status: 'queued', progress: { percent: 0, bytes: null, totalBytes: null } }),
    ...overrides,
  };
}

export function healthReport(overrides: Partial<HealthReport> = {}): HealthReport {
  return {
    status: 'ok',
    service: 'mediadock-api',
    version: '2.0.0',
    environment: 'test',
    uptimeSeconds: 120,
    timestamp: new Date('2026-01-01T00:00:00Z').toISOString(),
    checks: {
      api: { status: 'ok' },
      worker: {
        running: true,
        healthy: true,
        startedAt: new Date('2026-01-01T00:00:00Z').toISOString(),
        lastHeartbeatAt: new Date('2026-01-01T00:00:05Z').toISOString(),
        heartbeatAgeMs: 1000,
        recoveredJobs: 0,
        queue: { driver: 'memory', concurrency: 2, active: 0, queued: 0, completed: 3, failed: 0 },
        cleanup: { running: true, lastRunAt: null },
      },
      ffmpeg: { available: true, version: 'ffmpeg version 6.1', reason: null },
      ffprobe: { available: true, version: 'ffprobe version 6.1', reason: null },
      storage: { ready: true, freeBytes: 12_000_000_000, minFreeBytes: 209_715_200, meetsMinimum: true },
      mediaEngine: { enabled: true, available: true, version: '2026.11.23', reason: null },
    },
    providers: [
      capabilities(),
      capabilities({
        platform: 'instagram',
        displayName: 'Instagram',
        metadata: true,
        metadataSource: 'instagram-oembed',
        formatDiscovery: false,
        download: false,
        audioOnly: false,
        merge: false,
        limitations: ['No authorized public API exposes Instagram media streams, so downloads are not offered at all.'],
      }),
    ],
    limits: { maxFileSizeBytes: 536_870_912, maxJobDurationMs: 900_000, jobTtlMs: 1_800_000, concurrency: 2 },
    jobs: { total: 3, byStatus: { completed: 3 } },
    ...overrides,
  };
}
