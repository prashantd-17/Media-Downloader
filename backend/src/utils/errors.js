/**
 * Typed application errors. Every failure path in the API raises one of these so the HTTP layer
 * never has to guess a status code, and controllers never need to catch-and-generic-500.
 */
export class AppError extends Error {
  /**
   * @param {string} message human readable, safe to expose
   * @param {{ code: string, status?: number, details?: unknown, cause?: unknown, expose?: boolean, retryable?: boolean }} options
   */
  constructor(message, { code, status = 500, details, cause, expose = status < 500, retryable = false } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = details;
    this.expose = expose;
    this.retryable = retryable;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details) {
    super(message, { code: 'VALIDATION_ERROR', status: 400, details });
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = 'Request payload is too large') {
    super(message, { code: 'PAYLOAD_TOO_LARGE', status: 413 });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', code = 'NOT_FOUND') {
    super(message, { code, status: 404 });
  }
}

export class JobNotFoundError extends AppError {
  constructor(jobId) {
    super('This job does not exist, was cancelled, or has already expired.', {
      code: 'JOB_NOT_FOUND',
      status: 404,
      details: { jobId },
    });
  }
}

export class JobExpiredError extends AppError {
  constructor(jobId) {
    super('This job has expired and its files have been removed.', {
      code: 'JOB_EXPIRED',
      status: 410,
      details: { jobId },
    });
  }
}

export class JobNotReadyError extends AppError {
  constructor(status) {
    super('The media file is not ready to download yet.', {
      code: 'JOB_NOT_READY',
      status: 409,
      details: { status },
    });
  }
}

export class JobCancelledError extends AppError {
  constructor(message = 'The job was cancelled.') {
    super(message, { code: 'JOB_CANCELLED', status: 409 });
  }
}

export class JobNotCancellableError extends AppError {
  constructor(status) {
    super(`This job is already ${status} and can no longer be cancelled.`, {
      code: 'JOB_NOT_CANCELLABLE',
      status: 409,
      details: { status },
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You are not allowed to access this resource.', code = 'FORBIDDEN') {
    super(message, { code, status: 403 });
  }
}

export class UnsupportedError extends AppError {
  constructor(message, details) {
    super(message, { code: 'UNSUPPORTED_CAPABILITY', status: 422, details, expose: true });
  }
}

export class UnsupportedProviderError extends AppError {
  constructor(url) {
    super('This URL is not from a supported platform.', {
      code: 'UNSUPPORTED_PROVIDER',
      status: 422,
      details: { url: typeof url === 'string' ? url.slice(0, 200) : undefined },
    });
  }
}

export class UnsupportedUrlError extends AppError {
  constructor(message, details) {
    super(message, { code: 'UNSUPPORTED_URL', status: 422, details });
  }
}

export class ProviderError extends AppError {
  /**
   * @param {string} message
   * @param {{ code?: string, status?: number, details?: unknown, cause?: unknown, retryable?: boolean }} [options]
   *
   * `status` is overridable because "the platform throttled us" is a 503-with-Retry-After, not a
   * generic 502 — the distinction is what tells a client to back off instead of retrying blindly.
   */
  constructor(message, { code = 'PROVIDER_ERROR', status = 502, details, cause, retryable = true } = {}) {
    super(message, { code, status, details, cause, expose: true, retryable });
  }
}

export class ProviderUnavailableError extends AppError {
  constructor(platform, reason) {
    super(`The ${platform} provider is currently unavailable.`, {
      code: 'PROVIDER_UNAVAILABLE',
      status: 503,
      details: { platform, reason },
      retryable: true,
    });
  }
}

export class MediaUnavailableError extends AppError {
  constructor(message, details) {
    super(message, { code: 'MEDIA_UNAVAILABLE', status: 422, details, expose: true });
  }
}

export class ProcessingError extends AppError {
  constructor(message, { code = 'PROCESSING_FAILED', details, cause } = {}) {
    super(message, { code, status: 500, details, cause, expose: true });
  }
}

export class FfmpegUnavailableError extends AppError {
  constructor(message = 'Media processing tools are unavailable on this server.') {
    super(message, { code: 'FFMPEG_UNAVAILABLE', status: 503, details: { tool: 'ffmpeg' } });
  }
}

export class FfmpegFailedError extends AppError {
  constructor(message, details) {
    super(message, { code: 'FFMPEG_FAILED', status: 422, details, expose: true });
  }
}

export class StorageUnavailableError extends AppError {
  constructor(message, details) {
    super(message, { code: 'STORAGE_UNAVAILABLE', status: 503, details });
  }
}

export class FileTooLargeError extends AppError {
  constructor(maxBytes, actualBytes) {
    super('The media exceeds the maximum file size allowed by this server.', {
      code: 'FILE_TOO_LARGE',
      status: 413,
      details: { maxBytes, actualBytes },
    });
  }
}

export class BlockedDestinationError extends AppError {
  constructor(message, details) {
    super(message, { code: 'BLOCKED_DESTINATION', status: 400, details, expose: true });
  }
}

export class DownloadFailedError extends AppError {
  constructor(message, details) {
    super(message, { code: 'DOWNLOAD_FAILED', status: 502, details, expose: true, retryable: true });
  }
}

export class TimeoutError extends AppError {
  constructor(message = 'The operation timed out.', { code = 'TIMEOUT', details } = {}) {
    super(message, { code, status: 504, details, retryable: true });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests. Please slow down.', details) {
    super(message, { code: 'RATE_LIMITED', status: 429, details, expose: true });
  }
}

export class QueueSaturatedError extends AppError {
  constructor(details) {
    super('The processing queue is currently full. Please retry shortly.', {
      code: 'QUEUE_SATURATED',
      status: 503,
      details,
      retryable: true,
    });
  }
}

export function isAppError(error) {
  return error instanceof AppError;
}

/** Normalizes unknown throws into an AppError without leaking internals. */
export function toAppError(error, fallbackMessage = 'An unexpected error occurred.') {
  if (error instanceof AppError) return error;
  const wrapped = new AppError(fallbackMessage, {
    code: 'INTERNAL_ERROR',
    status: 500,
    cause: error,
    expose: false,
  });
  return wrapped;
}
