import { MediaFormat } from '../models/format.model';
import { JobStatus } from '../models/job.model';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** 1536 -> "1.5 KB" (binary units, like file managers). */
export function formatBytes(bytes: number | null | undefined, fractionDigits = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1);
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : value >= 100 ? 0 : fractionDigits;
  return `${value.toFixed(digits)} ${BYTE_UNITS[exponent]}`;
}

/** 3723 -> "1:02:03", 95 -> "1:35". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

/** Human "about 2 min" style estimate, used only for job ETA copy. */
export function formatEta(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `about ${Math.ceil(seconds)}s remaining`;
  const minutes = Math.ceil(seconds / 60);
  return `about ${minutes} min remaining`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeExpiry(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return null;
  const remainingMs = target - now;
  if (remainingMs <= 0) return 'expired';
  const minutes = Math.ceil(remainingMs / 60_000);
  return minutes <= 1 ? 'expires in under a minute' : `expires in ${minutes} min`;
}

/** Short technical descriptor for a format row, e.g. "MP4 · h264 · aac · 30 fps". */
export function describeFormat(format: MediaFormat): string {
  const parts: string[] = [format.container.toUpperCase()];
  if (format.videoCodec) parts.push(format.videoCodec);
  if (format.audioCodec) parts.push(format.audioCodec);
  else parts.push('no audio');
  if (format.fps) parts.push(`${format.fps} fps`);
  return parts.join(' · ');
}

export function audioAvailabilityLabel(format: MediaFormat): string {
  if (format.kind === 'audio') return 'Audio only';
  if (!format.hasAudio) return 'Video only';
  return format.requiresMux ? 'Sound combined on the server' : 'Video + sound';
}

/**
 * The one line a person actually reads: "1080p · MP4 · Video + sound".
 * No codecs, no stream ids, no tool names — those live in the optional technical details.
 */
export function formatTitle(format: MediaFormat): string {
  const container = format.container.toUpperCase();
  if (format.kind === 'audio') {
    const quality = format.bitrateKbps ? `${format.bitrateKbps} kbps` : 'Audio';
    return `${quality} · ${container}`;
  }
  const quality = format.resolution?.label ?? 'Video';
  return `${quality} · ${container} · ${format.hasAudio ? 'Video + sound' : 'Video only'}`;
}

export interface FormatBadge {
  label: string;
  tone: 'neutral' | 'success' | 'warning';
}

/** Plain-language badges. Each one maps to something the server actually reported. */
export function formatBadges(format: MediaFormat): FormatBadge[] {
  const badges: FormatBadge[] = [];
  if (!format.downloadable) {
    badges.push({ label: 'Not available on this server', tone: 'warning' });
  }
  if (format.kind === 'audio') {
    badges.push({ label: 'Audio only', tone: 'neutral' });
  } else if (!format.hasAudio) {
    badges.push({ label: 'No sound', tone: 'warning' });
  } else if (format.audioTranscode) {
    badges.push({ label: 'Sound prepared for this format', tone: 'neutral' });
  }
  if (format.requiresMux) {
    badges.push({ label: 'Picture and sound combined when ready', tone: 'neutral' });
  }
  if (format.fileSizeIsEstimate) {
    badges.push({ label: 'Approximate size', tone: 'neutral' });
  }
  if (badges.length === 0 && format.downloadable) {
    badges.push({ label: 'Ready to prepare', tone: 'success' });
  }
  return badges;
}

/** The optional "Technical details" disclosure. Everything here is server-reported fact. */
export function formatTechnicalDetails(format: MediaFormat): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [
    { label: 'File type', value: format.container.toUpperCase() },
    { label: 'Video track', value: format.videoCodec ? format.videoCodec : 'None' },
    { label: 'Audio track', value: format.audioCodec ? format.audioCodec : 'None' },
  ];
  if (format.sourceContainer && format.sourceContainer !== format.container) {
    rows.push({ label: 'Original file type', value: format.sourceContainer.toUpperCase() });
  }
  if (format.audioTranscode && format.audioTarget) {
    rows.push({ label: 'Audio prepared as', value: format.audioTarget });
  }
  if (format.fps) rows.push({ label: 'Frame rate', value: `${format.fps} fps` });
  if (format.resolution?.width && format.resolution?.height) {
    rows.push({ label: 'Resolution', value: `${format.resolution.width} × ${format.resolution.height}` });
  }
  if (format.bitrateKbps) rows.push({ label: 'Bitrate', value: `${Math.round(format.bitrateKbps)} kbps` });
  rows.push({ label: 'Size', value: sizeLabel(format) });
  return rows;
}

export function sizeLabel(format: MediaFormat): string {
  if (format.fileSizeBytes === null) return '—';
  return `${format.fileSizeIsEstimate ? '~' : ''}${formatBytes(format.fileSizeBytes)}`;
}

/**
 * Stage wording shown to people. The backend names the real stages; these are the friendly
 * equivalents — no "mux", no "probe", no tool names.
 */
export const STAGE_LABELS: Record<JobStatus, string> = {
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
};

const STAGE_SEQUENCE: JobStatus[] = [
  'queued',
  'validating',
  'inspecting',
  'downloading',
  'processing',
  'merging',
  'verifying',
  'completed',
];

/** Index of a status in the pipeline, used to render the stage track. */
export function stageIndex(status: JobStatus): number {
  const index = STAGE_SEQUENCE.indexOf(status);
  return index === -1 ? 0 : index;
}

export function stageTrack(showMerging = true): JobStatus[] {
  return showMerging
    ? STAGE_SEQUENCE.filter((status) => status !== 'merging' || showMerging)
    : STAGE_SEQUENCE.filter((status) => status !== 'merging');
}
