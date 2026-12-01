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
  return minutes <= 1 ? 'Available for less than a minute' : `Available for ${minutes} more minutes`;
}

/* =============================================================================
   Format presentation
   People read one line per option: what quality it is, what the file will be,
   and how big it is. Codecs, stream ids and container internals stay in the API.
   ========================================================================== */

/** "1080p" for video, "128 kbps" for audio. Never a codec name. */
export function formatQuality(format: MediaFormat): string {
  if (format.kind === 'audio') {
    return format.bitrateKbps ? `${Math.round(format.bitrateKbps)} kbps` : 'Standard quality';
  }
  return format.resolution?.label ?? 'Standard quality';
}

/** "MP4 · Video + audio" — the sentence that tells someone what they are choosing. */
export function formatOptionSubtitle(format: MediaFormat): string {
  const container = format.container.toUpperCase();
  if (format.kind === 'audio') return `${container} · Audio only`;
  if (!format.hasAudio) return `${container} · Video only, no sound`;
  return `${container} · Video + audio`;
}

/** "about 85 MB" / "Size unknown". A leading tilde is turned into words — no symbols to decode. */
export function formatSizeText(format: MediaFormat): string {
  if (format.fileSizeBytes === null) return 'Size unknown';
  const size = formatBytes(format.fileSizeBytes);
  return format.fileSizeIsEstimate ? `about ${size}` : size;
}

/** Why an option cannot be chosen, in plain words. `null` when it can. */
export function formatUnavailableReason(format: MediaFormat): string | null {
  return format.downloadable ? null : 'Too large for this server';
}

/** The label on the single primary button: "Download 1080p MP4". */
export function formatCtaLabel(format: MediaFormat): string {
  const container = format.container.toUpperCase();
  if (format.kind === 'audio') return `Download ${container} audio`;
  const quality = format.resolution?.label;
  return quality ? `Download ${quality} ${container}` : `Download ${container}`;
}

/** One plain sentence summarising the choice, e.g. "One MP4 file with video and audio, about 85 MB." */
export function formatSummaryLine(format: MediaFormat): string {
  const container = format.container.toUpperCase();
  const sizePart = format.fileSizeBytes === null ? '' : `, ${formatSizeText(format)}`;
  if (format.kind === 'audio') return `One ${container} audio file${sizePart}.`;
  if (!format.hasAudio) return `One ${container} file with picture only — no sound${sizePart}.`;
  return `One ${container} file with picture and sound${sizePart}.`;
}

export function sizeLabel(format: MediaFormat): string {
  return formatSizeText(format);
}

/* =============================================================================
   Job stages
   The server names the real stages; these are the friendly equivalents. The six
   steps below are the six states a person actually sees.
   ========================================================================== */

export const STAGE_LABELS: Record<JobStatus, string> = {
  queued: 'Preparing your download',
  validating: 'Preparing your download',
  inspecting: 'Finding the selected quality',
  downloading: 'Downloading your media',
  processing: 'Preparing your file',
  merging: 'Preparing your file',
  verifying: 'Checking your file',
  completed: 'Download ready',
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

/** Index of a status in the pipeline, used to order the progress steps. */
export function stageIndex(status: JobStatus): number {
  const index = STAGE_SEQUENCE.indexOf(status);
  return index === -1 ? 0 : index;
}
