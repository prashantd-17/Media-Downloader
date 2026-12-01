import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { JobService } from './job.service';
import { API_BASE_URL } from '../config/app-config';
import { ApiRequestError } from '../../models/api-response.model';
import { completedJob, createJobResponse, job as jobFixture } from '../../testing/fixtures';

const BASE = 'http://api.test/api';

/** Minimal EventSource stand-in (jsdom does not implement EventSource). */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, handler: EventListener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler as (event: MessageEvent<string>) => void);
    this.listeners.set(type, list);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data?: unknown): void {
    const event = { data: data === undefined ? '' : JSON.stringify(data) } as MessageEvent<string>;
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }

  static latest(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1);
    if (!instance) throw new Error('No EventSource was created');
    return instance;
  }

  static reset(): void {
    FakeEventSource.instances = [];
  }
}

const envelope = <T>(data: T) => ({ success: true as const, data });

describe('JobService', () => {
  let service: JobService;
  let http: HttpTestingController;
  const originalEventSource = (globalThis as { EventSource?: unknown }).EventSource;

  beforeEach(() => {
    FakeEventSource.reset();
    (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: API_BASE_URL, useValue: BASE }],
    });
    service = TestBed.inject(JobService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
    vi.useRealTimers();
  });

  it('creates a job, stores the capability token and opens the progress stream', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));

    const request = http.expectOne(`${BASE}/jobs`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ url: 'https://youtu.be/abc', formatId: 'yt:137+bestaudio' });
    request.flush(envelope(createJobResponse()));

    const created = await promise;
    expect(created.id).toBe('job_abc123def456');
    expect(service.job()?.id).toBe('job_abc123def456');
    expect(service.accessToken).toBe('test-access-token-1234567890');
    expect(service.creating()).toBe(false);
    expect(service.connection()).toBe('connecting');

    const source = FakeEventSource.latest();
    expect(source.url).toContain('/jobs/job_abc123def456/events');
    expect(source.url).toContain('token=test-access-token-1234567890');
    expect(sessionStorage.getItem('mediadock.job.v1')).toContain('job_abc123def456');
  });

  it('records a creation failure as a typed error and never opens a stream', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'nope'));
    http.expectOne(`${BASE}/jobs`).flush(
      { success: false, error: { code: 'INVALID_FORMAT', message: 'Unknown format' } },
      { status: 422, statusText: 'Unprocessable Entity' },
    );

    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('INVALID_FORMAT');
    expect(service.error()?.code).toBe('INVALID_FORMAT');
    expect(service.creating()).toBe(false);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('applies server-pushed state and closes the stream on a terminal status', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    const source = FakeEventSource.latest();
    source.emit('open');
    expect(service.connection()).toBe('live');

    source.emit('state', { type: 'state', at: new Date().toISOString(), job: jobFixture({ status: 'merging', progress: { percent: 88, bytes: 90_000, totalBytes: 100_000 } }) });
    expect(service.job()?.status).toBe('merging');
    expect(service.job()?.progress.percent).toBe(88);

    source.emit('state', { type: 'state', at: new Date().toISOString(), job: completedJob() });
    expect(service.job()?.status).toBe('completed');
    expect(source.closed).toBe(true);
    expect(service.connection()).toBe('closed');
    expect(sessionStorage.getItem('mediadock.job.v1')).toBeNull();
  });

  it('ignores malformed frames instead of corrupting the displayed state', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    const source = FakeEventSource.latest();
    source.emit('state', { type: 'state', job: null });
    source.listeners.get('state')?.[0]({ data: 'not-json' } as MessageEvent<string>);

    expect(service.job()?.status).toBe('queued');
  });

  it('falls back to polling when the stream errors before the job finishes', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    FakeEventSource.latest().emit('error');
    expect(service.connection()).toBe('polling');

    await new Promise((resolve) => setTimeout(resolve, 10));
    const poll = http.expectOne(`${BASE}/jobs/job_abc123def456`);
    expect(poll.request.headers.get('x-job-token')).toBe('test-access-token-1234567890');
    poll.flush(envelope(jobFixture({ status: 'processing', progress: { percent: 70, bytes: 70_000, totalBytes: 100_000 } })));
    expect(service.job()?.status).toBe('processing');
  });

  it('polls when the browser has no EventSource at all', async () => {
    (globalThis as { EventSource?: unknown }).EventSource = undefined;
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    expect(service.connection()).toBe('polling');
    await new Promise((resolve) => setTimeout(resolve, 10));
    http.expectOne(`${BASE}/jobs/job_abc123def456`).flush(envelope(jobFixture()));
  });

  it('cancels through DELETE and reflects the cancelled state', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    const cancellation = firstValueFrom(service.cancel());
    const request = http.expectOne(`${BASE}/jobs/job_abc123def456`);
    expect(request.request.method).toBe('DELETE');
    expect(request.request.headers.get('x-job-token')).toBe('test-access-token-1234567890');
    request.flush(envelope(jobFixture({ status: 'cancelled', actions: { canCancel: false, canDownload: false } })));

    await cancellation;
    expect(service.job()?.status).toBe('cancelled');
    expect(service.cancelling()).toBe(false);
  });

  it('refuses to cancel when no job is active', async () => {
    const error = (await firstValueFrom(service.cancel()).catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('NO_ACTIVE_JOB');
  });

  it('downloads the finished file as a blob', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;
    FakeEventSource.latest().emit('state', { type: 'state', job: completedJob() });

    const download = firstValueFrom(service.download());
    const request = http.expectOne(`${BASE}/jobs/job_abc123def456/download`);
    expect(request.request.headers.get('x-job-token')).toBe('test-access-token-1234567890');
    request.flush(new Blob(['video-bytes'], { type: 'video/mp4' }));

    await expect(download).resolves.toBeInstanceOf(Blob);
  });

  it('refuses to download before a job exists', async () => {
    const error = (await firstValueFrom(service.download()).catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('NO_ACTIVE_JOB');
  });

  it('restores a running job after a reload and reconnects the stream', async () => {
    sessionStorage.setItem(
      'mediadock.job.v1',
      JSON.stringify({ jobId: 'job_abc123def456', token: 'stored-token', createdAt: Date.now() }),
    );

    service.restoreIfPresent();
    expect(service.connection()).toBe('connecting');

    http.expectOne(`${BASE}/jobs/job_abc123def456`).flush(envelope(jobFixture({ status: 'downloading' })));
    expect(service.job()?.status).toBe('downloading');
    expect(FakeEventSource.latest().url).toContain('token=stored-token');
  });

  it('does not reconnect a job that already finished before the reload', () => {
    sessionStorage.setItem(
      'mediadock.job.v1',
      JSON.stringify({ jobId: 'job_abc123def456', token: 'stored-token', createdAt: Date.now() }),
    );

    service.restoreIfPresent();
    http.expectOne(`${BASE}/jobs/job_abc123def456`).flush(envelope(completedJob()));

    expect(service.job()?.status).toBe('completed');
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('drops a stale session when the server no longer knows the job', () => {
    sessionStorage.setItem(
      'mediadock.job.v1',
      JSON.stringify({ jobId: 'job_gone', token: 'stored-token', createdAt: Date.now() }),
    );

    service.restoreIfPresent();
    http.expectOne(`${BASE}/jobs/job_gone`).flush(
      { success: false, error: { code: 'JOB_NOT_FOUND', message: 'Unknown job' } },
      { status: 404, statusText: 'Not Found' },
    );

    expect(service.connection()).toBe('idle');
    expect(sessionStorage.getItem('mediadock.job.v1')).toBeNull();
  });

  it('ignores sessions older than the server TTL', () => {
    sessionStorage.setItem(
      'mediadock.job.v1',
      JSON.stringify({ jobId: 'job_abc123def456', token: 'stored-token', createdAt: Date.now() - 31 * 60 * 1000 }),
    );

    service.restoreIfPresent();
    http.expectNone(`${BASE}/jobs/job_abc123def456`);
    expect(sessionStorage.getItem('mediadock.job.v1')).toBeNull();
  });

  it('resets all client state', async () => {
    const promise = firstValueFrom(service.create('https://youtu.be/abc', 'yt:137+bestaudio'));
    http.expectOne(`${BASE}/jobs`).flush(envelope(createJobResponse()));
    await promise;

    service.reset();
    expect(service.job()).toBeNull();
    expect(service.connection()).toBe('idle');
    expect(service.accessToken).toBeNull();
    expect(FakeEventSource.latest().closed).toBe(true);
  });

  it('saves blobs through an anchor without leaking the object URL immediately', () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const create = vi.fn(() => 'blob:mediadock-test');
    (URL as unknown as { createObjectURL: typeof create }).createObjectURL = create;

    const clicked: string[] = [];
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      clicked.push(this.download);
    };

    try {
      service.saveBlob(new Blob(['x']), 'file.mp4');
      expect(clicked).toEqual(['file.mp4']);
      expect(revoke).not.toHaveBeenCalled();
    } finally {
      HTMLAnchorElement.prototype.click = originalClick;
    }
  });

  it('starts from an idle, empty state', () => {
    expect(service.job()).toBeNull();
    expect(service.connection()).toBe('idle');
    expect(service.error()).toBeNull();
    expect(service.creating()).toBe(false);
    expect(service.isTerminal).toBe(false);
  });
});
