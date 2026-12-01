import { ProviderCapabilities } from './media.model';

export interface BinaryCheck {
  available: boolean;
  version: string | null;
  reason?: string | null;
  path?: string;
  source?: string;
}

export interface HealthReport {
  status: 'ok' | 'degraded' | 'down';
  service: string;
  version: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
  checks: {
    api: { status: string };
    worker: {
      running: boolean;
      healthy: boolean;
      startedAt: string | null;
      lastHeartbeatAt: string | null;
      heartbeatAgeMs: number | null;
      recoveredJobs: number;
      queue: { driver: string; concurrency: number; active: number; queued: number; completed: number; failed: number };
      cleanup: { running: boolean; lastRunAt: string | null } | null;
    };
    ffmpeg: BinaryCheck;
    ffprobe: BinaryCheck;
    storage: { ready: boolean; freeBytes: number | null; minFreeBytes: number; meetsMinimum: boolean | null };
    mediaEngine: { enabled: boolean; available: boolean; version: string | null; reason: string | null };
  };
  providers: ProviderCapabilities[];
  limits: {
    maxFileSizeBytes: number;
    maxJobDurationMs: number;
    jobTtlMs: number;
    concurrency: number;
  };
  jobs: { total: number; byStatus: Record<string, number> };
}
