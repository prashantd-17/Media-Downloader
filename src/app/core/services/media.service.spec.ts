import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { MediaService } from './media.service';
import { API_BASE_URL } from '../config/app-config';
import { inspection, healthReport } from '../../testing/fixtures';

const BASE = 'http://api.test/api';

describe('MediaService', () => {
  let service: MediaService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: API_BASE_URL, useValue: BASE }],
    });
    service = TestBed.inject(MediaService);
    http = TestBed.inject(HttpTestingController);
  });

  it('posts the trimmed URL to the inspect endpoint', async () => {
    const promise = firstValueFrom(service.inspect('  https://www.youtube.com/watch?v=abc  '));
    const request = http.expectOne(`${BASE}/media/inspect`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ url: 'https://www.youtube.com/watch?v=abc' });
    request.flush({ success: true, data: inspection() });
    await expect(promise).resolves.toMatchObject({ platform: 'youtube' });
  });

  it('shares one in-flight request for the same URL (double-click protection)', () => {
    const first = service.inspect('https://youtu.be/abc');
    const second = service.inspect('https://youtu.be/abc');
    expect(second).toBe(first);
    first.subscribe();
    second.subscribe();
    http.expectOne(`${BASE}/media/inspect`).flush({ success: true, data: inspection() });
  });

  it('does not reuse a completed request', async () => {
    const first = firstValueFrom(service.inspect('https://youtu.be/abc'));
    http.expectOne(`${BASE}/media/inspect`).flush({ success: true, data: inspection() });
    await first;

    const second = firstValueFrom(service.inspect('https://youtu.be/abc'));
    http.expectOne(`${BASE}/media/inspect`).flush({ success: true, data: inspection() });
    await second;
  });

  it('caches the health report until it is reset or refreshed', async () => {
    const first = firstValueFrom(service.health());
    http.expectOne(`${BASE}/health`).flush({ success: true, data: healthReport() });
    const report = await first;

    const cached = await firstValueFrom(service.health());
    expect(cached).toBe(report);
    http.verify();

    const refreshed = firstValueFrom(service.health(true));
    http.expectOne(`${BASE}/health`).flush({ success: true, data: healthReport() });
    await refreshed;
  });

  it('clears caches on reset so a retry reaches the network again', async () => {
    const first = firstValueFrom(service.health());
    http.expectOne(`${BASE}/health`).flush({ success: true, data: healthReport() });
    await first;

    service.reset();

    const second = firstValueFrom(service.health());
    http.expectOne(`${BASE}/health`).flush({ success: true, data: healthReport() });
    await second;
  });
});
