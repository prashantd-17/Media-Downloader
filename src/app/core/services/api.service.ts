import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, throwError, timeout, TimeoutError as RxTimeoutError } from 'rxjs';
import { API_BASE_URL } from '../config/app-config';
import { ApiEnvelope, ApiRequestError } from '../../models/api-response.model';

export interface RequestOptions {
  body?: unknown;
  /** Job capability token, sent as a header — never in a URL that could be logged. */
  token?: string;
  params?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Single entry point for the HTTP API.
 *
 * Responsibilities kept out of components:
 *  - absolute URL construction from the injected base,
 *  - envelope unwrapping (`{ success, data }`),
 *  - mapping transport/HTTP failures into a typed `ApiRequestError`,
 *  - request timeouts.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = inject(API_BASE_URL);

  get<T>(path: string, options: RequestOptions = {}): Observable<T> {
    return this.request<T>('GET', path, options);
  }

  post<T>(path: string, body: unknown, options: RequestOptions = {}): Observable<T> {
    return this.request<T>('POST', path, { ...options, body });
  }

  delete<T>(path: string, options: RequestOptions = {}): Observable<T> {
    return this.request<T>('DELETE', path, options);
  }

  /** Raw blob request (media download) — no JSON envelope. */
  getBlob(path: string, options: RequestOptions = {}): Observable<Blob> {
    return this.http
      .get(`${this.baseUrl}${path}`, {
        headers: this.headers(options),
        responseType: 'blob',
        observe: 'response',
        withCredentials: false,
      })
      .pipe(
        timeout({ each: options.timeoutMs ?? 120_000 }),
        map((response) => response.body ?? new Blob()),
        catchError((error: unknown) => throwError(() => this.toApiError(error))),
      );
  }

  private request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, options: RequestOptions): Observable<T> {
    return this.http
      .request<ApiEnvelope<T>>(method, `${this.baseUrl}${path}`, {
        headers: this.headers(options),
        body: options.body ?? null,
        params: options.params,
        observe: 'body',
        withCredentials: false,
      })
      .pipe(
        timeout({ each: options.timeoutMs ?? 45_000 }),
        map((envelope) => {
          if (!envelope || typeof envelope !== 'object') {
            throw new ApiRequestError('The server returned an unreadable response.', 'INVALID_RESPONSE', 502);
          }
          if (envelope.success === false) {
            const { error } = envelope;
            throw new ApiRequestError(error.message, error.code, 200, error.details, error.requestId, error.retryable);
          }
          if (envelope.success !== true) {
            throw new ApiRequestError('The server returned an unreadable response.', 'INVALID_RESPONSE', 502);
          }
          return envelope.data;
        }),
        catchError((error: unknown) => throwError(() => this.toApiError(error))),
      );
  }

  private headers(options: RequestOptions): HttpHeaders {
    let headers = new HttpHeaders({ accept: 'application/json' });
    if (options.token) headers = headers.set('x-job-token', options.token);
    return headers;
  }

  /** Normalizes anything thrown by HttpClient into a typed, user-safe error. */
  private toApiError(error: unknown): ApiRequestError {
    if (error instanceof ApiRequestError) return error;
    if (error instanceof RxTimeoutError || (error as Error)?.name === 'TimeoutError') {
      return new ApiRequestError('The server took too long to respond. Please try again.', 'TIMEOUT', 504, undefined, undefined, true);
    }
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) {
        return new ApiRequestError(
          'The MediaDock API could not be reached. Check that the backend is running and the API base URL is correct.',
          'NETWORK_ERROR',
          0,
          undefined,
          undefined,
          true,
        );
      }
      const payload = error.error as ApiEnvelope<unknown> | string | null;
      if (payload && typeof payload === 'object' && 'error' in payload && payload.error) {
        return new ApiRequestError(
          payload.error.message,
          payload.error.code,
          error.status,
          payload.error.details,
          payload.error.requestId,
          payload.error.retryable ?? error.status >= 500,
        );
      }
      return new ApiRequestError(
        typeof payload === 'string' && payload.length < 300 ? payload : `Request failed with status ${error.status}.`,
        'HTTP_ERROR',
        error.status,
        undefined,
        undefined,
        error.status >= 500,
      );
    }
    const message = error instanceof Error ? error.message : 'An unexpected error occurred.';
    return new ApiRequestError(message, 'UNKNOWN_ERROR', 0);
  }
}
