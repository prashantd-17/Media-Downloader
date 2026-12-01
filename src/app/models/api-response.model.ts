/** The backend's single response envelope: `{ success, data }` or `{ success, error }`. */
export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
  retryable?: boolean;
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiFailure {
  success: false;
  error: ApiErrorPayload;
}

export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

/** Normalized error thrown by the API layer, so components never parse HTTP responses. */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: unknown,
    readonly requestId?: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }

  /** Field-level validation messages, if the backend supplied them. */
  get fieldErrors(): { field: string | null; message: string }[] {
    if (!Array.isArray(this.details)) return [];
    return this.details.filter(
      (item): item is { field: string | null; message: string } =>
        typeof item === 'object' && item !== null && 'message' in item,
    );
  }

  get isOffline(): boolean {
    return this.status === 0;
  }
}
