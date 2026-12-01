import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HomePage } from './home.page';
import { MediaService } from '../../core/services/media.service';
import { JobService } from '../../core/services/job.service';
import { PlatformService } from '../../core/services/platform.service';
import { NotificationService } from '../../core/services/notification.service';
import { JobServiceStub, MediaServiceStub, PlatformServiceStub } from '../../testing/test-doubles';
import { healthReport, inspection, job as jobFixture } from '../../testing/fixtures';
import { MediaInspection } from '../../models/media.model';
import { ApiRequestError } from '../../models/api-response.model';

class NotificationStub {
  messages: { kind: string; message: string; detail?: string }[] = [];
  info(message: string, detail?: string) { this.messages.push({ kind: 'info', message, detail }); return 1; }
  warning(message: string, detail?: string) { this.messages.push({ kind: 'warning', message, detail }); return 2; }
  error(message: string, detail?: string) { this.messages.push({ kind: 'error', message, detail }); return 3; }
  success(message: string, detail?: string) { this.messages.push({ kind: 'success', message, detail }); return 4; }
  dismiss() { /* no-op */ }
  clear() { /* no-op */ }
}

class PendingMediaStub extends MediaServiceStub {
  readonly subject = new Subject<MediaInspection>();
  override inspect(): Subject<MediaInspection> {
    return this.subject;
  }
}

describe('HomePage', () => {
  let fixture: ComponentFixture<HomePage>;
  let component: HomePage;
  let media: MediaServiceStub;
  let jobs: JobServiceStub;
  let platform: PlatformServiceStub;
  let notifications: NotificationStub;

  beforeEach(() => {
    media = new MediaServiceStub();
    jobs = new JobServiceStub();
    platform = new PlatformServiceStub();
    notifications = new NotificationStub();
  });

  afterEach(() => TestBed.resetTestingModule());

  function create(mediaOverride?: MediaServiceStub): HTMLElement {
    if (mediaOverride) media = mediaOverride;
    TestBed.configureTestingModule({
      imports: [HomePage],
      providers: [
        { provide: MediaService, useValue: media },
        { provide: JobService, useValue: jobs },
        { provide: PlatformService, useValue: platform },
        { provide: NotificationService, useValue: notifications },
      ],
    });
    fixture = TestBed.createComponent(HomePage);
    component = fixture.componentInstance;
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('renders the hero, workspace, platform matrix and responsible-use notice', () => {
    const element = create();
    expect(element.textContent).toContain('Your media.');
    expect(element.textContent).toContain('Your format.');
    expect(element.textContent).toContain('Your control.');
    expect(element.textContent).toContain('Authorized media workspace');
    expect(element.querySelector('[data-testid="inspector-form"]')).toBeTruthy();
    expect(element.querySelector('#platforms')).toBeTruthy();
    expect(element.textContent).toContain('Responsible use');
  });

  it('loads platform capabilities on init', () => {
    create();
    expect(platform.loadCalls).toBe(1);
  });

  it('summarises the engine and server limits from the health report', () => {
    const element = create();
    // Plain language only: no binary names or version strings in the interface.
    expect(element.textContent).toContain('downloads ready');
    expect(element.textContent).not.toContain('2026.11.23');
    expect(element.textContent).toContain('512 MB');
  });

  it('inspects a submitted URL and renders the result', () => {
    const element = create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    fixture.detectChanges();

    expect(media.inspectCalls).toEqual(['https://www.youtube.com/watch?v=aqz-KE-bpKQ']);
    expect(element.querySelector('[data-testid="inspection-result"]')).toBeTruthy();
    expect(element.querySelector('[data-testid="media-preview"]')).toBeTruthy();
    expect(element.querySelector('[data-testid="format-selector"]')).toBeTruthy();
    expect(notifications.messages.some((entry) => entry.kind === 'success')).toBe(true);
  });

  it('shows a skeleton while the inspection is in flight', () => {
    const pending = new PendingMediaStub();
    const element = create(pending);

    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    fixture.detectChanges();
    expect(element.querySelector('[data-testid="inspect-skeleton"]')).toBeTruthy();

    pending.subject.next(inspection());
    pending.subject.complete();
    fixture.detectChanges();

    expect(element.querySelector('[data-testid="inspect-skeleton"]')).toBeNull();
    expect(element.querySelector('[data-testid="inspection-result"]')).toBeTruthy();
  });

  it('surfaces a structured inspection failure with its code and request id', () => {
    media.inspectResult = new ApiRequestError(
      'Instagram does not expose downloadable streams through an authorized interface.',
      'UNSUPPORTED_CAPABILITY',
      422,
      undefined,
      'req_42',
    );
    const element = create();

    component.onInspect('https://www.instagram.com/p/abc/');
    fixture.detectChanges();

    const error = element.querySelector('[data-testid="inspect-error"]');
    expect(error?.textContent).toContain('does not expose downloadable streams');
    expect(error?.textContent).toContain('UNSUPPORTED_CAPABILITY');
    expect(error?.textContent).toContain('req_42');
    expect(element.querySelector('[data-testid="inspection-result"]')).toBeNull();
  });

  it('retries the last URL after a failure', () => {
    media.inspectResult = new ApiRequestError('Source unavailable', 'PROVIDER_UNAVAILABLE', 503);
    create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');

    media.inspectResult = inspection();
    component.onRetryInspect();
    fixture.detectChanges();

    expect(media.inspectCalls).toEqual(['https://youtu.be/aqz-KE-bpKQ', 'https://youtu.be/aqz-KE-bpKQ']);
    expect(fixture.nativeElement.querySelector('[data-testid="inspection-result"]')).toBeTruthy();
  });

  it('starts a job with the canonical URL and the selected format id', () => {
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');

    component.onPrepare(inspection().formats[0]);
    fixture.detectChanges();

    expect(jobs.createCalls).toEqual([
      { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', formatId: 'yt:137+140' },
    ]);
    expect(notifications.messages.some((entry) => entry.detail?.includes('reported live'))).toBe(true);
  });

  it('reports a rejected job creation without hiding the reason', () => {
    jobs.createResult = new ApiRequestError('That format is no longer offered.', 'INVALID_FORMAT', 422);
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');

    component.onPrepare(inspection().formats[0]);

    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'error', detail: 'That format is no longer offered.' });
  });

  it('ignores a second prepare while one is already running', () => {
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    jobs.creating.set(true);

    component.onPrepare(inspection().formats[0]);

    expect(jobs.createCalls).toHaveLength(0);
  });

  it('clears the previous job when a new source is inspected', () => {
    create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    expect(jobs.resetCalls).toBe(1);
  });

  it('warns instead of implying a download when the item is not processable', () => {
    media.inspectResult = inspection({
      downloadable: false,
      formats: [],
      audioOptions: [],
      limitations: ['Instagram does not expose downloadable streams.'],
      capabilities: { ...inspection().capabilities, canCreateJob: false, download: false, formatDiscovery: false },
    });
    create();

    component.onInspect('https://www.instagram.com/p/abc/');
    fixture.detectChanges();

    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'warning' });
    expect(notifications.messages.at(-1)?.detail).toContain('Instagram does not expose downloadable streams.');
    expect(fixture.nativeElement.textContent).toContain('not processable');
  });

  it('shows the download manager only once a job exists', () => {
    create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeNull();

    jobs.pushJob(jobFixture());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeTruthy();
  });

  it('exposes the engine state in plain language when it is disabled', () => {
    platform.setHealth(
      healthReport({
        checks: {
          ...healthReport().checks,
          mediaEngine: { enabled: false, available: false, version: null, reason: 'ENABLE_YTDLP is off' },
        },
      }),
    );
    const element = create();
    expect(element.textContent).toContain('descriptions only');
  });

  it('does not submit while an inspection is already running', () => {
    let calls = 0;
    const stub = new MediaServiceStub();
    const original = stub.inspect.bind(stub);
    stub.inspect = (url: string) => {
      calls += 1;
      return original(url);
    };
    create(stub);

    component.inspecting.set(true);
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');

    expect(calls).toBe(0);
  });
});
