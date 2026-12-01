import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { describe, beforeEach, afterEach, expect, it } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import { API_BASE_URL } from '../config/app-config';
import { ApiRequestError } from '../../models/api-response.model';

const BASE = 'http://api.test/api';

describe('ApiService', () => {
  let service: ApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: BASE },
      ],
    });
    service = TestBed.inject(ApiService);
    http = TestBed.inject(HttpTestingController);
  });

  it('builds absolute URLs and unwraps the success envelope', async () => {
    const promise = firstValueFrom(service.get<{ status: string }>('/health'));
    const request = http.expectOne(`${BASE}/health`);
    expect(request.request.method).toBe('GET');
    request.flush({ success: true, data: { status: 'ok' } });
    await expect(promise).resolves.toEqual({ status: 'ok' });
  });

  it('sends the JSON body on POST', async () => {
    const promise = firstValueFrom(service.post('/media/inspect', { url: 'https://youtu.be/x' }));
    const request = http.expectOne(`${BASE}/media/inspect`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ url: 'https://youtu.be/x' });
    request.flush({ success: true, data: { ok: true } });
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it('sends the job token as a header, never as a query parameter', async () => {
    const promise = firstValueFrom(service.get('/jobs/job_1', { token: 'secret-token' }));
    const request = http.expectOne(`${BASE}/jobs/job_1`);
    expect(request.request.headers.get('x-job-token')).toBe('secret-token');
    expect(request.request.urlWithParams).not.toContain('secret-token');
    request.flush({ success: true, data: { id: 'job_1' } });
    await promise;
  });

  it('maps a 200 response containing an error envelope to ApiRequestError', async () => {
    const promise = firstValueFrom(service.post('/jobs', {}));
    http.expectOne(`${BASE}/jobs`).flush({
      success: false,
      error: { code: 'INVALID_FORMAT', message: 'Unknown format', details: [{ field: 'formatId', message: 'not offered' }], requestId: 'req_1' },
    });
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiRequestError);
    const apiError = error as ApiRequestError;
    expect(apiError.code).toBe('INVALID_FORMAT');
    expect(apiError.message).toBe('Unknown format');
    expect(apiError.requestId).toBe('req_1');
    expect(apiError.fieldErrors).toEqual([{ field: 'formatId', message: 'not offered' }]);
  });

  it('keeps the HTTP status and structured details from a real error response', async () => {
    const promise = firstValueFrom(service.post('/jobs', {}));
    http.expectOne(`${BASE}/jobs`).flush(
      { success: false, error: { code: 'FILE_TOO_LARGE', message: 'Too large', retryable: false } },
      { status: 413, statusText: 'Payload Too Large' },
    );
    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('FILE_TOO_LARGE');
    expect(error.status).toBe(413);
    expect(error.retryable).toBe(false);
  });

  it('treats status 0 as an unreachable API and marks it retryable', async () => {
    const promise = firstValueFrom(service.get('/health'));
    http.expectOne(`${BASE}/health`).error(new ProgressEvent('error'));
    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
    expect(error.retryable).toBe(true);
    expect(error.isOffline).toBe(true);
  });

  it('falls back to a generic code for unstructured error bodies', async () => {
    const promise = firstValueFrom(service.get('/health'));
    http.expectOne(`${BASE}/health`).flush('boom', { status: 500, statusText: 'Server Error' });
    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.status).toBe(500);
    expect(error.retryable).toBe(true);
  });

  it('rejects an unreadable envelope instead of returning undefined', async () => {
    const promise = firstValueFrom(service.get('/health'));
    http.expectOne(`${BASE}/health`).flush({ data: null });
    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error.code).toBe('INVALID_RESPONSE');
    expect(error.status).toBe(502);
  });

  it('downloads blobs without an envelope', async () => {
    const promise = firstValueFrom(service.getBlob('/jobs/job_1/download', { token: 'secret-token' }));
    const request = http.expectOne(`${BASE}/jobs/job_1/download`);
    expect(request.request.headers.get('x-job-token')).toBe('secret-token');
    expect(request.request.responseType).toBe('blob');
    request.flush(new Blob(['abc'], { type: 'video/mp4' }));
    const blob = await promise;
    expect(blob.size).toBe(3);
  });

  it('maps a failed blob download to a typed error without leaking the raw body', async () => {
    const promise = firstValueFrom(service.getBlob('/jobs/job_1/download'));
    // A blob response has no JSON envelope available synchronously, so the HTTP status is the
    // contract: it must still surface as a typed, non-retryable error.
    http.expectOne(`${BASE}/jobs/job_1/download`).flush(new Blob(['{"error":"expired"}']), {
      status: 410,
      statusText: 'Gone',
    });
    const error = (await promise.catch((caught: unknown) => caught)) as ApiRequestError;
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error.status).toBe(410);
    expect(error.code).toBe('HTTP_ERROR');
    expect(error.message).toContain('410');
  });

  it('uses DELETE for cancellation', async () => {
    const promise = firstValueFrom(service.delete('/jobs/job_1', { token: 'secret-token' }));
    const request = http.expectOne(`${BASE}/jobs/job_1`);
    expect(request.request.method).toBe('DELETE');
    request.flush({ success: true, data: { status: 'cancelled' } });
    await expect(promise).resolves.toEqual({ status: 'cancelled' });
  });
});
