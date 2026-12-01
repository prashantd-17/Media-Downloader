import { Provider, signal } from '@angular/core';
import { Observable, of, throwError } from 'rxjs';
import { MediaService } from '../core/services/media.service';
import { JobService, ConnectionState } from '../core/services/job.service';
import { PlatformService } from '../core/services/platform.service';
import { MediaInspection, ProviderCapabilities } from '../models/media.model';
import { CreateJobResponse, Job } from '../models/job.model';
import { ApiRequestError } from '../models/api-response.model';
import { HealthReport } from '../models/health.model';
import { inspection, createJobResponse, completedJob, job as jobFixture, healthReport } from './fixtures';

/**
 * Hand-written test doubles for the stateful services. Component specs run against these, so they
 * assert UI behaviour; HTTP plumbing has its own specs against HttpTestingController.
 *
 * They expose the same signals as the real services (real `signal()`, not fakes) so `computed()`
 * values in components recompute exactly as they do in production.
 */
export class MediaServiceStub {
  inspectResult: MediaInspection | Error = inspection();
  healthResult: HealthReport | Error = healthReport();
  inspectCalls: string[] = [];
  healthCalls = 0;
  resetCalls = 0;

  inspect(url: string): Observable<MediaInspection> {
    this.inspectCalls.push(url);
    return this.inspectResult instanceof Error ? throwError(() => this.inspectResult) : of(this.inspectResult);
  }

  health(): Observable<HealthReport> {
    this.healthCalls += 1;
    return this.healthResult instanceof Error ? throwError(() => this.healthResult) : of(this.healthResult);
  }

  reset(): void {
    this.resetCalls += 1;
  }
}

export class JobServiceStub {
  readonly job = signal<Job | null>(null);
  readonly connection = signal<ConnectionState>('idle');
  readonly creating = signal(false);
  readonly cancelling = signal(false);
  readonly error = signal<ApiRequestError | null>(null);

  createCalls: { url: string; formatId: string }[] = [];
  cancelCalls = 0;
  downloadCalls = 0;
  restoreCalls = 0;
  resetCalls = 0;
  savedBlobs: { blob: Blob; fileName: string }[] = [];

  createResult: CreateJobResponse | Error = createJobResponse();
  cancelResult: Job | Error = jobFixture({ status: 'cancelled', stage: 'cancelled', actions: { canCancel: false, canDownload: false } });
  downloadResult: Blob | Error = new Blob(['media-bytes'], { type: 'video/mp4' });

  get isTerminal(): boolean {
    const current = this.job();
    return !!current && ['completed', 'failed', 'cancelled'].includes(current.status);
  }

  get accessToken(): string | null {
    return 'test-access-token-1234567890';
  }

  create(url: string, formatId: string): Observable<Job> {
    this.createCalls.push({ url, formatId });
    if (this.createResult instanceof Error) {
      this.error.set(this.createResult instanceof ApiRequestError ? this.createResult : new ApiRequestError('failed', 'UNKNOWN', 0));
      return throwError(() => this.createResult);
    }
    this.job.set(this.createResult.job);
    this.connection.set('connecting');
    return of(this.createResult.job);
  }

  cancel(): Observable<Job> {
    this.cancelCalls += 1;
    if (this.cancelResult instanceof Error) return throwError(() => this.cancelResult);
    this.job.set(this.cancelResult);
    this.connection.set('closed');
    return of(this.cancelResult);
  }

  download(): Observable<Blob> {
    this.downloadCalls += 1;
    if (this.downloadResult instanceof Error) return throwError(() => this.downloadResult);
    return of(this.downloadResult);
  }

  saveBlob(blob: Blob, fileName: string): void {
    this.savedBlobs.push({ blob, fileName });
  }

  reset(): void {
    this.resetCalls += 1;
    this.job.set(null);
    this.error.set(null);
    this.connection.set('idle');
  }

  restoreIfPresent(): void {
    this.restoreCalls += 1;
  }

  connect(): void {
    /* no-op */
  }

  /** Test helper: simulate the server pushing a new state. */
  pushJob(next: Job): void {
    this.job.set(next);
  }

  /** Test helper: go straight to a finished job. */
  complete(): void {
    this.job.set(completedJob());
    this.connection.set('closed');
  }
}

export class PlatformServiceStub {
  readonly health = signal<HealthReport | null>(healthReport());
  readonly loading = signal(false);
  readonly failed = signal(false);

  loadCalls = 0;
  readonly providers = () => (this.health()?.providers ?? []).filter((provider) => provider.platform !== 'fixture');
  readonly engineAvailable = () => this.health()?.checks.mediaEngine.available === true;
  readonly status = () => this.health()?.status ?? null;

  load(): void {
    this.loadCalls += 1;
  }

  capabilitiesFor(platform: string): ProviderCapabilities | null {
    return this.providers().find((provider) => provider.platform === platform) ?? null;
  }

  detect(url: string): string | null {
    if (/youtu\.be|youtube\.com/.test(url)) return 'youtube';
    if (/instagram\.com/.test(url)) return 'instagram';
    return null;
  }

  setHealth(report: HealthReport | null): void {
    this.health.set(report);
  }
}

export function provideMediaStub(stub: MediaServiceStub): Provider {
  return { provide: MediaService, useValue: stub };
}

export function provideJobStub(stub: JobServiceStub): Provider {
  return { provide: JobService, useValue: stub };
}

export function providePlatformStub(stub: PlatformServiceStub): Provider {
  return { provide: PlatformService, useValue: stub };
}
