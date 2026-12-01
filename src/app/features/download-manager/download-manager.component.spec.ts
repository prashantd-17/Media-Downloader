import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { DownloadManagerComponent } from './download-manager.component';
import { JobService } from '../../core/services/job.service';
import { NotificationService } from '../../core/services/notification.service';
import { JobServiceStub } from '../../testing/test-doubles';
import { completedJob, job as jobFixture } from '../../testing/fixtures';
import { ApiRequestError } from '../../models/api-response.model';

class NotificationStub {
  messages: { kind: string; message: string; detail?: string }[] = [];
  info(message: string, detail?: string) { this.messages.push({ kind: 'info', message, detail }); return 1; }
  warning(message: string, detail?: string) { this.messages.push({ kind: 'warning', message, detail }); return 2; }
  error(message: string, detail?: string) { this.messages.push({ kind: 'error', message, detail }); return 3; }
  success(message: string, detail?: string) { this.messages.push({ kind: 'success', message, detail }); return 4; }
  dismiss() { /* no-op */ }
  clear() { this.messages = []; }
}

describe('DownloadManagerComponent', () => {
  let fixture: ComponentFixture<DownloadManagerComponent>;
  let jobs: JobServiceStub;
  let notifications: NotificationStub;

  beforeEach(() => {
    jobs = new JobServiceStub();
    notifications = new NotificationStub();
    TestBed.configureTestingModule({
      imports: [DownloadManagerComponent],
      providers: [
        { provide: JobService, useValue: jobs },
        { provide: NotificationService, useValue: notifications },
      ],
    });
    fixture = TestBed.createComponent(DownloadManagerComponent);
    fixture.detectChanges();
  });

  function render(): HTMLElement {
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('renders nothing until a job exists', () => {
    expect(fixture.nativeElement.querySelector('[data-testid="download-manager"]')).toBeNull();
  });

  it('shows the server-provided percentage and byte count, never its own estimate', () => {
    jobs.pushJob(jobFixture());
    const element = render();

    expect(element.textContent).toContain('Example media title');
    expect(element.textContent).toContain('1080p');
    expect(element.querySelector('[data-testid="progress-percent"]')?.textContent).toBe('42%');
    expect(element.textContent).toContain('11.7 KB received');
    expect(element.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('42');
  });

  it('names the six steps a download goes through', () => {
    jobs.pushJob(jobFixture({ status: 'merging', stage: 'merging' }));
    const element = render();
    const steps = Array.from(element.querySelectorAll('.step')).map((step) => step.textContent?.trim() ?? '');

    expect(steps).toEqual([
      'Preparing your download',
      'Finding the selected quality',
      'Downloading your media',
      'Preparing your file',
      'Checking your file',
      'Download ready',
    ]);
    const current = element.querySelector('.step[data-state="current"]');
    expect(current?.textContent).toContain('Preparing your file');
    expect(element.querySelector('.step[data-state="done"]')?.textContent).toContain('Preparing your download');
  });

  it('offers cancellation while the job can be cancelled', () => {
    jobs.pushJob(jobFixture());
    const element = render();

    const cancel = element.querySelector('[data-testid="cancel-button"]') as HTMLButtonElement | null;
    expect(cancel).toBeTruthy();
    cancel?.click();
    fixture.detectChanges();
    expect(jobs.cancelCalls).toBe(1);
    expect(notifications.messages.some((entry) => entry.kind === 'info')).toBe(true);
  });

  it('reports a cancel failure without pretending the job stopped', () => {
    jobs.cancelResult = new ApiRequestError('Job already finished', 'JOB_NOT_CANCELLABLE', 409);
    jobs.pushJob(jobFixture());
    render();

    (fixture.nativeElement.querySelector('[data-testid="cancel-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'error' });
  });

  it('translates a failure into plain language and still allows a retry', () => {
    jobs.pushJob(
      jobFixture({
        status: 'failed',
        stage: 'merging',
        error: { code: 'FFMPEG_FAILED', message: 'The media pipeline failed.' },
        actions: { canCancel: false, canDownload: false },
      }),
    );
    const element = render();
    const card = element.querySelector('[data-testid="job-error"]');

    expect(card?.textContent).toContain('We couldn’t prepare your file. Please try another quality.');
    // The raw code is never part of the customer-facing message.
    expect(card?.querySelector('h2')?.textContent).not.toContain('FFMPEG_FAILED');
    // It stays available behind an optional disclosure for support.
    expect(card?.textContent).toContain('Support details');
    expect(card?.textContent).toContain('FFMPEG_FAILED');
    expect(element.textContent).toContain('Nothing was kept on the server');

    (element.querySelector('[data-testid="retry-button"]') as HTMLButtonElement).click();
    expect(jobs.resetCalls).toBe(1);
  });

  it('states plainly that a cancelled job left no files', () => {
    jobs.pushJob(
      jobFixture({ status: 'cancelled', stage: 'cancelled', actions: { canCancel: false, canDownload: false } }),
    );
    const element = render();
    expect(element.querySelector('[data-testid="job-cancelled"]')?.textContent).toContain('Download cancelled');
    expect(element.textContent).toContain('temporary files were deleted');
  });

  it('presents a verified result with real file facts', () => {
    jobs.pushJob(completedJob());
    const element = render();
    const result = element.querySelector('[data-testid="job-complete"]');

    expect(result?.textContent).toContain('Your download is ready!');
    expect(result?.textContent).toContain('Example media title [1080p].mp4');
    expect(result?.textContent).toContain('100 MB');
    expect(result?.textContent).toContain('6:12');
    // The container shown after completion is the produced file's, not the requested one.
    expect(result?.textContent).toContain('1080p · MP4');
    expect(element.textContent).toContain('Available for');
    expect(element.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('downloads through the service and saves the blob under the server file name', () => {
    jobs.pushJob(completedJob());
    const element = render();

    (element.querySelector('[data-testid="download-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(jobs.downloadCalls).toBe(1);
    expect(jobs.savedBlobs).toHaveLength(1);
    expect(jobs.savedBlobs[0].fileName).toBe('Example media title [1080p].mp4');
    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'success' });
  });

  it('surfaces a download failure instead of claiming success', () => {
    jobs.downloadResult = new ApiRequestError('The file expired.', 'JOB_EXPIRED', 410);
    jobs.pushJob(completedJob());
    const element = render();

    (element.querySelector('[data-testid="download-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(jobs.savedBlobs).toHaveLength(0);
    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'error' });
    expect(notifications.messages.at(-1)?.message).toContain('expired');
    expect((fixture.nativeElement.querySelector('[data-testid="download-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers "download another" and clears the job', () => {
    jobs.pushJob(completedJob());
    const element = render();

    (element.querySelector('[data-testid="another-button"]') as HTMLButtonElement).click();
    expect(jobs.resetCalls).toBe(1);
  });

  it('tells the user when updates slow down or stop', () => {
    jobs.pushJob(jobFixture());
    jobs.connection.set('polling');
    expect(render().textContent).toContain('Updating a little slower than usual');

    jobs.connection.set('error');
    expect(render().textContent).toContain('We lost contact with the server');
  });
});
