import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { Subscription, Observable, map, tap, catchError, throwError, timer, switchMap, takeWhile } from 'rxjs';
import { API_BASE_URL } from '../config/app-config';
import { ApiService } from './api.service';
import { ApiRequestError } from '../../models/api-response.model';
import {
  CreateJobResponse,
  Job,
  JobEventPayload,
  TERMINAL_JOB_STATUSES,
} from '../../models/job.model';

export type ConnectionState = 'idle' | 'connecting' | 'live' | 'polling' | 'closed' | 'error';

interface StoredSession {
  jobId: string;
  token: string;
  createdAt: number;
}

const STORAGE_KEY = 'mediadock.job.v1';
const POLL_INTERVAL_MS = 1500;

/**
 * Owns the lifecycle of one processing job at a time: creation, live progress (SSE with a polling
 * fallback), cancellation, and the authorized download.
 *
 * Progress is never computed here — every number comes from the server.
 */
@Injectable({ providedIn: 'root' })
export class JobService {
  private readonly api = inject(ApiService);
  private readonly baseUrl = inject(API_BASE_URL);
  private readonly destroyRef = inject(DestroyRef);

  readonly job = signal<Job | null>(null);
  readonly connection = signal<ConnectionState>('idle');
  readonly creating = signal(false);
  readonly cancelling = signal(false);
  readonly error = signal<ApiRequestError | null>(null);

  private token: string | null = null;
  private eventSource: EventSource | null = null;
  private pollSubscription: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.disconnect());
  }

  get isTerminal(): boolean {
    const current = this.job();
    return !!current && TERMINAL_JOB_STATUSES.includes(current.status);
  }

  get accessToken(): string | null {
    return this.token;
  }

  /** POST /api/jobs, then subscribes to that job's progress stream. */
  create(url: string, formatId: string): Observable<Job> {
    this.disconnect();
    this.error.set(null);
    this.creating.set(true);

    return this.api.post<CreateJobResponse>('/jobs', { url, formatId }).pipe(
      tap((response) => {
        this.token = response.accessToken;
        this.job.set(response.job);
        this.persistSession(response.jobId, response.accessToken);
        this.connect(response.jobId);
      }),
      map((response) => response.job),
      catchError((error: unknown) => {
        const apiError = error instanceof ApiRequestError ? error : new ApiRequestError('Could not start the job.', 'UNKNOWN', 0);
        this.error.set(apiError);
        this.creating.set(false);
        return throwError(() => apiError);
      }),
      tap({ next: () => this.creating.set(false), error: () => this.creating.set(false) }),
    );
  }

  /** Opens an SSE stream; falls back to polling when the browser or a proxy drops it. */
  connect(jobId: string): void {
    this.closeStreams();
    if (!this.token) {
      this.connection.set('error');
      return;
    }
    if (typeof EventSource === 'undefined') {
      this.startPolling(jobId);
      return;
    }

    this.connection.set('connecting');
    const url = `${this.baseUrl}/jobs/${jobId}/events?token=${encodeURIComponent(this.token)}`;
    const source = new EventSource(url);
    this.eventSource = source;

    const handleState = (event: MessageEvent<string>) => {
      try {
        const payload = JSON.parse(event.data) as JobEventPayload;
        if (!payload?.job) return;
        this.applyJob(payload.job);
        // A terminal frame already moved the connection to 'closed'; don't overwrite it.
        if (!this.isTerminal) this.connection.set('live');
      } catch {
        // Ignore malformed frames; the polling fallback (or the next frame) recovers.
      }
    };

    source.addEventListener('state', handleState as EventListener);
    source.addEventListener('open', () => this.connection.set('live'));
    source.addEventListener('error', () => {
      if (this.isTerminal) {
        this.closeStreams();
        this.connection.set('closed');
        return;
      }
      // A single SSE failure is common behind proxies; fall back to polling rather than showing
      // stale progress forever.
      this.startPolling(jobId);
    });
  }

  private startPolling(jobId: string): void {
    this.closeStreams();
    if (!this.token || this.isTerminal) return;
    this.connection.set('polling');

    this.pollSubscription = timer(0, POLL_INTERVAL_MS)
      .pipe(
        switchMap(() => this.api.get<Job>(`/jobs/${jobId}`, { token: this.token ?? undefined })),
        takeWhile((job) => !TERMINAL_JOB_STATUSES.includes(job.status), true),
      )
      .subscribe({
        next: (job) => this.applyJob(job),
        error: (error: unknown) => {
          const apiError = error instanceof ApiRequestError ? error : null;
          if (apiError) this.error.set(apiError);
          this.connection.set('error');
        },
        complete: () => {
          this.connection.set(this.isTerminal ? 'closed' : 'error');
        },
      });
  }

  private applyJob(job: Job): void {
    this.job.set(job);
    if (TERMINAL_JOB_STATUSES.includes(job.status)) {
      this.closeStreams();
      this.connection.set('closed');
      if (job.status === 'completed') this.clearSession();
    }
  }

  /** DELETE /api/jobs/:id — the server aborts the underlying work and deletes partial files. */
  cancel(): Observable<Job> {
    const current = this.job();
    if (!current || !this.token) {
      return throwError(() => new ApiRequestError('There is no active job to cancel.', 'NO_ACTIVE_JOB', 400));
    }
    this.cancelling.set(true);
    return this.api.delete<Job>(`/jobs/${current.id}`, { token: this.token }).pipe(
      tap((job) => {
        this.applyJob(job);
        this.cancelling.set(false);
      }),
      catchError((error: unknown) => {
        this.cancelling.set(false);
        return throwError(() => error);
      }),
    );
  }

  /**
   * Fetches the produced file as a blob and hands it to the browser.
   * The capability token travels in a header, so it never appears in a URL or in server logs.
   */
  download(): Observable<Blob> {
    const current = this.job();
    if (!current || !this.token) {
      return throwError(() => new ApiRequestError('There is no finished job to download.', 'NO_ACTIVE_JOB', 400));
    }
    return this.api.getBlob(`/jobs/${current.id}/download`, { token: this.token, timeoutMs: 300_000 });
  }

  /** Saves a blob to disk using an anchor with a temporary object URL. */
  saveBlob(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  /** Restores progress after a page reload (the server keeps the job for its TTL). */
  restoreIfPresent(): void {
    const session = this.readSession();
    if (!session) return;
    this.token = session.token;
    this.connection.set('connecting');
    this.api.get<Job>(`/jobs/${session.jobId}`, { token: session.token }).subscribe({
      next: (job) => {
        this.applyJob(job);
        if (!TERMINAL_JOB_STATUSES.includes(job.status)) this.connect(session.jobId);
      },
      error: () => {
        this.clearSession();
        this.token = null;
        this.connection.set('idle');
      },
    });
  }

  /** Clears client state so a new job can be prepared. */
  reset(): void {
    this.disconnect();
    this.token = null;
    this.job.set(null);
    this.error.set(null);
    this.connection.set('idle');
    this.clearSession();
  }

  private disconnect(): void {
    this.closeStreams();
  }

  private closeStreams(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.pollSubscription?.unsubscribe();
    this.pollSubscription = null;
  }

  private persistSession(jobId: string, token: string): void {
    try {
      const session: StoredSession = { jobId, token, createdAt: Date.now() };
      window.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Storage can be unavailable (private mode); resuming is a convenience, not a requirement.
    }
  }

  private readSession(): StoredSession | null {
    try {
      const raw = window.sessionStorage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StoredSession;
      if (!parsed?.jobId || !parsed?.token) return null;
      if (Date.now() - parsed.createdAt > 30 * 60 * 1000) {
        this.clearSession();
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private clearSession(): void {
    try {
      window.sessionStorage?.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
