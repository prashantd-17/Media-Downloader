import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HomePage } from './home.page';
import { MediaService } from '../../core/services/media.service';
import { JobService } from '../../core/services/job.service';
import { PlatformService } from '../../core/services/platform.service';
import { NotificationService } from '../../core/services/notification.service';
import { JobServiceStub, MediaServiceStub, PlatformServiceStub } from '../../testing/test-doubles';
import { inspection, job as jobFixture } from '../../testing/fixtures';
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

  it('opens with the headline, the link field and the trust row', () => {
    const element = create();

    expect(element.textContent).toContain('Your videos.');
    expect(element.textContent).toContain('Ready to save.');
    expect(element.textContent).toContain('Paste a video link, choose your quality');
    expect(element.querySelector('[data-testid="inspector-form"]')).toBeTruthy();
    expect(element.textContent).toContain('No account needed');
    // The workspace stays out of the way until there is something to show.
    expect(element.querySelector('#workspace')).toBeNull();
  });

  it('loads platform capabilities and restores an unfinished download on init', () => {
    create();
    expect(platform.loadCalls).toBe(1);
    // A reload mid-download picks the job back up from the server.
    expect(jobs.restoreCalls).toBe(1);
  });

  it('renders the supporting sections without developer jargon', () => {
    const element = create();
    expect(element.querySelector('#platforms')).toBeTruthy();
    expect(element.querySelector('#how-it-works')).toBeTruthy();
    expect(element.querySelector('#faq')).toBeTruthy();

    // No engine versions, no pipeline diagram, no capability matrix.
    expect(element.textContent).not.toContain('2026.11.23');
    expect(element.textContent).not.toContain('FFmpeg');
    expect(element.textContent).not.toContain('yt-dlp');
    expect(element.textContent).not.toContain('512 MB');
  });

  it('inspects a submitted URL and shows the preview and format options', () => {
    const element = create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    fixture.detectChanges();

    expect(media.inspectCalls).toEqual(['https://www.youtube.com/watch?v=aqz-KE-bpKQ']);
    expect(element.querySelector('[data-testid="inspection-result"]')).toBeTruthy();
    expect(element.querySelector('[data-testid="media-preview"]')).toBeTruthy();
    expect(element.querySelector('[data-testid="format-selector"]')).toBeTruthy();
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

  it('explains an inspection failure in plain language and keeps the reference for support', () => {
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

    const card = element.querySelector('[data-testid="inspect-error"]');
    expect(card?.textContent).toContain('We couldn’t access this video');
    // Machine codes never appear in the message the person reads …
    expect(card?.querySelector('.failure__message')?.textContent).not.toContain('UNSUPPORTED_CAPABILITY');
    // … but stay behind the optional disclosure.
    expect(card?.textContent).toContain('Support details');
    expect(card?.textContent).toContain('UNSUPPORTED_CAPABILITY');
    expect(card?.textContent).toContain('req_42');
    expect(element.querySelector('[data-testid="inspection-result"]')).toBeNull();
  });

  it('offers a retry for a temporary failure', () => {
    media.inspectResult = new ApiRequestError('Source unavailable', 'PROVIDER_UNAVAILABLE', 503);
    const element = create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    fixture.detectChanges();

    expect(element.querySelector('[data-testid="inspect-error"]')?.textContent).toContain('Try again');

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
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeTruthy();
  });

  it('reports a rejected job creation in plain language', () => {
    jobs.createResult = new ApiRequestError('That format is no longer offered.', 'INVALID_FORMAT', 422);
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');

    component.onPrepare(inspection().formats[0]);

    expect(notifications.messages.at(-1)?.kind).toBe('error');
    expect(notifications.messages.at(-1)?.message).toBe('That quality is no longer available');
    expect(notifications.messages.at(-1)?.detail).not.toContain('INVALID_FORMAT');
  });

  it('hides the chooser while a download is running so a second job cannot be started by accident', () => {
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="format-selector"]')).toBeTruthy();

    jobs.pushJob(jobFixture({ status: 'downloading' }));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="format-selector"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeTruthy();
  });

  it('brings the chooser back after the job reaches a final state', () => {
    create();
    component.onInspect('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    jobs.pushJob(jobFixture({ status: 'downloading' }));
    fixture.detectChanges();

    jobs.pushJob(jobFixture({ status: 'failed', error: { code: 'TIMEOUT', message: 'timed out' } }));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="format-selector"]')).toBeTruthy();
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
    expect(fixture.nativeElement.textContent).toContain('Instagram does not expose downloadable streams');
  });

  it('shows the download panel only once a job exists', () => {
    create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeNull();

    jobs.pushJob(jobFixture());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeTruthy();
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

  it('resets the page when the person chooses a different link', () => {
    create();
    component.onInspect('https://youtu.be/aqz-KE-bpKQ');
    fixture.detectChanges();

    component.onChangeLink();
    fixture.detectChanges();

    expect(component.inspection()).toBeNull();
    expect(fixture.nativeElement.querySelector('#workspace')).toBeNull();
  });
});
