export type JobStatus =
  | 'queued'
  | 'validating'
  | 'inspecting'
  | 'downloading'
  | 'processing'
  | 'merging'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['completed', 'failed', 'cancelled'];

export const JOB_STAGE_ORDER: readonly JobStatus[] = [
  'queued',
  'validating',
  'inspecting',
  'downloading',
  'processing',
  'verifying',
  'completed',
];

export interface JobProgress {
  percent: number;
  bytes: number | null;
  totalBytes: number | null;
}

export interface JobError {
  code: string;
  message: string;
  details?: unknown;
}

export interface JobOutput {
  fileName: string;
  sizeBytes: number;
  container: string;
  durationSec: number | null;
  hasAudio: boolean | null;
  hasVideo: boolean | null;
}

export interface JobVerification {
  passed: boolean;
  container: string;
  durationSec: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  verifiedAt: string;
}

export interface JobFormatSummary {
  id: string;
  kind: string;
  label: string;
  container: string;
  resolution: { width: number | null; height: number | null; label: string | null } | null;
  fileSizeBytes: number | null;
}

export interface JobHistoryEntry {
  at: string;
  status: JobStatus;
  message: string;
}

export interface Job {
  id: string;
  status: JobStatus;
  stage: JobStatus;
  stageLabel: string;
  statusLabel: string;
  progress: JobProgress;
  platform: string;
  title: string | null;
  formatId: string;
  format: JobFormatSummary | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string | null;
  attempts: number;
  error: JobError | null;
  verification: JobVerification | null;
  output: JobOutput | null;
  actions: { canCancel: boolean; canDownload: boolean };
  history: JobHistoryEntry[];
}

export interface CreateJobResponse {
  jobId: string;
  status: JobStatus;
  accessToken: string;
  job: Job;
}

export interface JobEventPayload {
  type: string;
  job: Job;
  at: string;
}
