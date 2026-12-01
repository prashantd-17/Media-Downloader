import { ApiRequestError } from '../models/api-response.model';
import { JobError } from '../models/job.model';

/**
 * Plain-language error copy.
 *
 * The API reports stable machine codes; people should never read them. Every failure the product
 * can produce is translated here into one sentence that says what happened and what to do next.
 * Nothing that identifies internals (paths, tool names, stack frames) ever reaches this layer.
 */
export interface FriendlyError {
  title: string;
  message: string;
  /** Optional next step shown under the message. */
  hint?: string;
  /** True when trying the same action again is a sensible offer. */
  canRetry: boolean;
  /** Tone drives the icon and colour of the card. */
  tone: 'danger' | 'warning' | 'info';
}

const FALLBACK: FriendlyError = {
  title: 'Something went wrong',
  message: 'Please try again in a moment.',
  canRetry: true,
  tone: 'danger',
};

const BY_CODE: Record<string, FriendlyError> = {
  // ---------- the link itself ----------
  INVALID_URL: {
    title: 'That link does not look right',
    message: 'Please enter a valid video link.',
    hint: 'Copy the link straight from the video page or the app’s Share menu.',
    canRetry: false,
    tone: 'warning',
  },
  VALIDATION_ERROR: {
    title: 'That link does not look right',
    message: 'Please enter a valid video link.',
    canRetry: false,
    tone: 'warning',
  },
  UNSUPPORTED_URL: {
    title: 'That link is not available',
    message: 'Please enter a valid YouTube or Instagram link.',
    hint: 'Only single videos and posts can be processed — not channels, playlists or profiles.',
    canRetry: false,
    tone: 'warning',
  },
  UNSUPPORTED_PROVIDER: {
    title: 'This platform is not supported yet',
    message: 'This platform isn’t supported yet. MediaDock works with YouTube and Instagram.',
    canRetry: false,
    tone: 'warning',
  },
  UNSUPPORTED_CAPABILITY: {
    title: 'This item is not available',
    message: 'We couldn’t access this video. It may be private or unavailable.',
    hint: 'Downloads for this kind of content are switched off on this server.',
    canRetry: false,
    tone: 'warning',
  },
  MEDIA_UNAVAILABLE: {
    title: 'This video is not available',
    message: 'We couldn’t access this video. It may be private or unavailable.',
    canRetry: false,
    tone: 'warning',
  },
  PROVIDER_REJECTED: {
    title: 'This video is not available',
    message: 'We couldn’t access this video. It may be private or unavailable.',
    canRetry: false,
    tone: 'warning',
  },
  PROVIDER_NO_VIDEO: {
    title: 'No video found',
    message: 'We couldn’t find a downloadable video in this post.',
    canRetry: false,
    tone: 'warning',
  },
  SOURCE_NO_VIDEO: {
    title: 'No video found',
    message: 'We couldn’t find a downloadable video in this post.',
    canRetry: false,
    tone: 'warning',
  },
  SOURCE_NO_AUDIO: {
    title: 'No audio found',
    message: 'This item doesn’t include any audio to save.',
    canRetry: false,
    tone: 'warning',
  },
  INVALID_FORMAT: {
    title: 'That quality is no longer available',
    message: 'The source changed while you were choosing. Please pick another quality.',
    canRetry: true,
    tone: 'warning',
  },

  // ---------- the service ----------
  NETWORK_ERROR: {
    title: 'Connection interrupted',
    // Also used when the server cannot reach the platform: both mean "nothing was lost, try again".
    message: 'We couldn’t reach the platform just now. Please check your connection and try again.',
    canRetry: true,
    tone: 'danger',
  },
  TIMEOUT: {
    title: 'This is taking too long',
    message: 'The server took too long to answer. Please try again in a moment.',
    canRetry: true,
    tone: 'warning',
  },
  RATE_LIMITED: {
    title: 'Too many requests right now',
    // Covers both directions of throttling: this browser asking too often, and the platform limiting
    // this server. Neither is the user's fault, and both clear on their own.
    message: 'Requests are being limited at the moment. Please wait a minute and try again.',
    hint: 'Platform limits on this server usually clear within an hour.',
    canRetry: true,
    tone: 'warning',
  },
  QUEUE_SATURATED: {
    title: 'The server is busy',
    message: 'All download slots are in use right now. Please try again in a moment.',
    canRetry: true,
    tone: 'warning',
  },
  STORAGE_UNAVAILABLE: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    hint: 'The server could not prepare temporary storage for this download.',
    canRetry: true,
    tone: 'danger',
  },
  FILE_TOO_LARGE: {
    title: 'That file is too large',
    message: 'This file is larger than this server allows. Please choose a lower quality.',
    canRetry: true,
    tone: 'warning',
  },

  // ---------- the work ----------
  PROVIDER_UNAVAILABLE: {
    title: 'The source is not answering',
    message: 'We couldn’t reach the platform just now. Please try again in a moment.',
    canRetry: true,
    tone: 'warning',
  },
  PROVIDER_FAILURE: {
    title: 'The download did not finish',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  PROVIDER_MALFORMED_RESPONSE: {
    title: 'The download did not finish',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  PROVIDER_NO_OUTPUT: {
    title: 'The download did not finish',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  // The server-side engine classifications added with the stream-discovery fix. They are distinct
  // codes so the copy can be specific instead of collapsing into "something went wrong".
  // ---- the nine engine categories (backend/src/services/processing/engine-errors.js) ----
  VIDEO_UNAVAILABLE: {
    title: 'This video is not available',
    message: 'We couldn’t access this video. It may be private, removed, region-locked or age-restricted.',
    canRetry: false,
    tone: 'warning',
  },
  UNSUPPORTED_CONTENT: {
    title: 'This video can’t be processed',
    message: 'This kind of content can’t be downloaded here — for example DRM-protected titles or live streams.',
    hint: 'Try a different video.',
    canRetry: false,
    tone: 'warning',
  },
  EMPTY_FORMATS: {
    title: 'No downloadable quality found',
    message: 'We couldn’t find a downloadable quality for this video right now.',
    hint: 'This is usually temporary. Please try again in a little while.',
    canRetry: true,
    tone: 'warning',
  },
  PLAYER_CHALLENGE_FAILED: {
    title: 'The video could not be read',
    message: 'We couldn’t read this video’s streams. The platform may be challenging this server.',
    hint: 'Please try again shortly.',
    canRetry: true,
    tone: 'warning',
  },
  EXTRACTION_FAILED: {
    title: 'The video could not be read',
    message: 'The platform sent something we couldn’t read. Please try again in a little while.',
    canRetry: true,
    tone: 'warning',
  },
  EXTRACTION_TIMEOUT: {
    title: 'This is taking too long',
    message: 'Reading this video took too long. Please try again in a moment.',
    canRetry: true,
    tone: 'warning',
  },
  PROCESS_FAILED: {
    title: 'The server could not read this video',
    message: 'The server couldn’t start its download engine for this video. Please try again in a moment.',
    canRetry: true,
    tone: 'danger',
  },

  PROVIDER_NO_FORMATS: {
    title: 'No downloadable quality found',
    message: 'We couldn’t find a downloadable quality for this video right now.',
    hint: 'This is usually temporary. Please try again in a little while.',
    canRetry: true,
    tone: 'warning',
  },
  PROVIDER_PLAYER_CHALLENGE: {
    title: 'The video could not be read',
    message: 'We couldn’t read this video’s streams just now.',
    hint: 'Please try again in a moment.',
    canRetry: true,
    tone: 'warning',
  },
  PROVIDER_RATE_LIMITED: {
    title: 'Too many requests right now',
    message: 'The platform is limiting how much this server can fetch. Please try again shortly.',
    canRetry: true,
    tone: 'warning',
  },
  PROVIDER_FORBIDDEN: {
    title: 'The source refused the request',
    message: 'The platform turned down this request from the server. Please try again shortly.',
    canRetry: true,
    tone: 'warning',
  },
  PROVIDER_JS_RUNTIME: {
    title: 'This server cannot read this video',
    message: 'The server’s download engine cannot decode this platform’s player right now.',
    hint: 'This is a server configuration issue, not a problem with your link.',
    canRetry: false,
    tone: 'danger',
  },
  PROVIDER_UNSUPPORTED_URL: {
    title: 'That link is not supported',
    message: 'The download engine does not recognise this link.',
    canRetry: false,
    tone: 'warning',
  },
  DOWNLOAD_FAILED: {
    title: 'The download did not finish',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  DOWNLOAD_TIMEOUT: {
    title: 'The download took too long',
    message: 'This video took too long to download. Please try a lower quality.',
    canRetry: true,
    tone: 'warning',
  },
  FFMPEG_FAILED: {
    title: 'We could not prepare the file',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  FFMPEG_TIMEOUT: {
    title: 'We could not prepare the file',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  FFMPEG_UNAVAILABLE: {
    title: 'We could not prepare the file',
    message: 'We couldn’t prepare your file. Please try again in a moment.',
    canRetry: true,
    tone: 'danger',
  },
  VERIFY_NO_VIDEO: {
    title: 'The finished file was not right',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  VERIFY_NO_AUDIO: {
    title: 'The finished file was not right',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  VERIFY_TRUNCATED: {
    title: 'The download stopped early',
    message: 'The file arrived incomplete, so we deleted it. Please try again.',
    canRetry: true,
    tone: 'warning',
  },
  VERIFY_EMPTY_FILE: {
    title: 'The download stopped early',
    message: 'The file arrived empty, so we deleted it. Please try again.',
    canRetry: true,
    tone: 'warning',
  },
  VERIFY_MISSING_FILE: {
    title: 'The download did not finish',
    message: 'We couldn’t prepare your file. Please try another quality.',
    canRetry: true,
    tone: 'danger',
  },
  ENGINE_UNAVAILABLE: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    hint: 'This server could not start its download engine.',
    canRetry: true,
    tone: 'danger',
  },
  ENGINE_NOT_CONFIGURED: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    hint: 'Downloads are not set up on this server.',
    canRetry: false,
    tone: 'danger',
  },
  ENGINE_CONFIGURATION: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    hint: 'Downloads are not set up correctly on this server.',
    canRetry: false,
    tone: 'danger',
  },
  JOB_EXPIRED: {
    title: 'This download expired',
    message: 'Files are only kept for a short while. Please start the download again.',
    canRetry: true,
    tone: 'warning',
  },
  WORKER_RESTARTED: {
    title: 'The server restarted',
    message: 'The server restarted while preparing your file. Please try again.',
    canRetry: true,
    tone: 'warning',
  },
  JOB_TIMEOUT: {
    title: 'The download took too long',
    message: 'This video took too long to prepare. Please try a lower quality.',
    canRetry: true,
    tone: 'warning',
  },
  JOB_ABORTED: {
    title: 'The download stopped',
    message: 'The download was stopped before it finished. Please try again.',
    canRetry: true,
    tone: 'warning',
  },
  JOB_CANCELLED: {
    title: 'Download cancelled',
    message: 'This download was cancelled.',
    canRetry: false,
    tone: 'info',
  },
  INTERNAL_ERROR: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    canRetry: true,
    tone: 'danger',
  },
  INVALID_RESPONSE: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    canRetry: true,
    tone: 'danger',
  },
  HTTP_ERROR: {
    title: 'Something went wrong',
    message: 'Something went wrong. Please try again in a moment.',
    canRetry: true,
    tone: 'danger',
  },
  UNKNOWN_ERROR: FALLBACK,
};

/** Translates a code (plus the server's own sentence, if it is safe to show) into friendly copy. */
export function explainError(error: JobError | ApiRequestError | null | undefined): FriendlyError {
  if (!error) return FALLBACK;
  const mapped = BY_CODE[error.code];
  if (mapped) return mapped;
  return FALLBACK;
}

/** The support reference shown behind an optional disclosure — never in the main message. */
export function supportReference(error: JobError | ApiRequestError | null | undefined): { code?: string; requestId?: string } {
  if (!error) return {};
  const requestId = error instanceof ApiRequestError ? error.requestId : undefined;
  return { code: error.code, requestId };
}
