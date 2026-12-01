import { ProviderCapabilities } from './media.model';

export interface BinaryCheck {
  available: boolean;
  version: string | null;
  reason?: string | null;
  path?: string;
  source?: string;
}

/** The five honest states a capability can be in (mirrors the backend enum). */
export type CapabilityStatus =
  | 'ready'
  | 'partially_configured'
  | 'temporarily_unavailable'
  | 'not_supported'
  | 'configuration_error';

export type CapabilityDimension =
  | 'toolAvailability'
  | 'providerConfiguration'
  | 'formatDiscovery'
  | 'download'
  | 'processing'
  | 'verification';

export interface ProviderCapabilityReport {
  platform: string;
  displayName: string;
  enabled: boolean;
  status: CapabilityStatus;
  statusLabel: string;
  dimensions: Record<CapabilityDimension, CapabilityStatus>;
  dimensionLabels: Record<CapabilityDimension, string>;
  metadata: boolean;
  notes: string[];
}

export interface CapabilityReport {
  checkedAt: string;
  overall: CapabilityStatus;
  overallLabel: string;
  summary: string;
  downloadAvailable: boolean;
  tools: { name: string; status: CapabilityStatus; version: string | null; detail: string }[];
  pipeline: Record<string, CapabilityStatus>;
  providers: ProviderCapabilityReport[];
  encoders: string[] | null;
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
  /** Present on current backends; older deployments omit it, so the UI must degrade gracefully. */
  capabilities?: CapabilityReport;
  downloadAvailable?: boolean;
  limits: {
    maxFileSizeBytes: number;
    maxJobDurationMs: number;
    jobTtlMs: number;
    concurrency: number;
  };
  jobs: { total: number; byStatus: Record<string, number> };
}
