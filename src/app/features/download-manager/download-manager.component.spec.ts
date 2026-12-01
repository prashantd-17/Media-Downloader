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
  clear() { /* no-op */ }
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
  });

  function detect(): HTMLElement {
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('renders nothing until a job exists', () => {
    const element = detect();
    expect(element.querySelector('[data-testid="download-manager"]')).toBeNull();
  });

  it('restores an in-flight job after a reload', () => {
    detect();
    expect(jobs.restoreCalls).toBe(1);
  });

  it('shows the server-provided stage and percentage, never its own estimate', () => {
    jobs.pushJob(jobFixture({ status: 'downloading', stageLabel: 'Downloading from source', progress: { percent: 42, bytes: 12_000, totalBytes: 48_000 } }));
    const element = detect();

    expect(element.textContent).toContain('Downloading from source');
    expect(element.querySelector('[data-testid="progress-percent"]')?.textContent).toBe('42%');
    expect(element.textContent).toContain('11.7 KB received');
  });

  it('renders a stage track that combines picture and sound only for muxed formats', () => {
    jobs.pushJob(jobFixture({ format: { ...jobFixture().format!, kind: 'video+audio' } }));
    let element = detect();
    // Plain language in the UI: no "mux", no tool names.
    expect(element.textContent).toContain('Combining picture and sound');

    jobs.pushJob(jobFixture({ format: { ...jobFixture().format!, kind: 'audio' } }));
    element = detect();
    expect(element.textContent).not.toContain('Combining picture and sound');
  });

  it('offers cancellation while the job can be cancelled', () => {
    jobs.pushJob(jobFixture({ actions: { canCancel: true, canDownload: false } }));
    const element = detect();
    const cancel = element.querySelector('[data-testid="cancel-button"]') as HTMLButtonElement;
    expect(cancel).toBeTruthy();

    cancel.click();

    expect(jobs.cancelCalls).toBe(1);
    expect(notifications.messages.some((entry) => entry.kind === 'info')).toBe(true);
  });

  it('reports a cancel failure without pretending the job stopped', () => {
    jobs.cancelResult = new ApiRequestError('Job already finished', 'JOB_NOT_CANCELLABLE', 409);
    jobs.pushJob(jobFixture({ actions: { canCancel: true, canDownload: false } }));
    detect();

    (fixture.nativeElement.querySelector('[data-testid="cancel-button"]') as HTMLButtonElement).click();

    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'error', detail: 'Job already finished' });
  });

  it('shows the failure code and offers a clean restart', () => {
    jobs.pushJob(
      jobFixture({
        status: 'failed',
        stage: 'failed',
        error: { code: 'FFMPEG_FAILED', message: 'The media pipeline failed.', details: { stage: 'merging' } },
        actions: { canCancel: false, canDownload: false },
      }),
    );
    const element = detect();

    expect(element.querySelector('[data-testid="job-error"]')?.textContent).toContain('The media pipeline failed.');
    expect(element.querySelector('[data-testid="job-error"]')?.textContent).toContain('FFMPEG_FAILED');
    expect(element.querySelector('[data-testid="job-error"]')?.textContent).toContain('merging');
    expect(element.textContent).toContain('Temporary files for this job were removed.');

    (element.querySelector('[data-testid="retry-button"]') as HTMLButtonElement).click();
    expect(jobs.resetCalls).toBe(1);
  });

  it('states plainly that a cancelled job left no files', () => {
    jobs.pushJob(jobFixture({ status: 'cancelled', stage: 'cancelled', actions: { canCancel: false, canDownload: false } }));
    const element = detect();
    expect(element.querySelector('[data-testid="job-cancelled"]')?.textContent).toContain('files were deleted');
  });

  it('presents a verified result with real file facts', () => {
    jobs.pushJob(completedJob());
    const element = detect();
    const result = element.querySelector('[data-testid="job-complete"]');
    expect(result?.textContent).toContain('Example media title [1080p].mp4');
    expect(result?.textContent).toContain('100 MB');
    expect(result?.textContent).toContain('mp4');
    expect(result?.textContent).toContain('video + audio');
    expect(element.textContent).toContain('expires in');
  });

  it('downloads through the service and saves the blob under the server file name', () => {
    jobs.pushJob(completedJob());
    const element = detect();

    (element.querySelector('[data-testid="download-button"]') as HTMLButtonElement).click();

    expect(jobs.downloadCalls).toBe(1);
    expect(jobs.savedBlobs).toHaveLength(1);
    expect(jobs.savedBlobs[0].fileName).toBe('Example media title [1080p].mp4');
    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'success' });
  });

  it('surfaces a download failure instead of claiming success', () => {
    jobs.downloadResult = new ApiRequestError('The file expired.', 'JOB_EXPIRED', 410);
    jobs.pushJob(completedJob());
    detect();

    (fixture.nativeElement.querySelector('[data-testid="download-button"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(jobs.savedBlobs).toHaveLength(0);
    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'error', detail: 'The file expired.' });
    expect((fixture.nativeElement.querySelector('[data-testid="download-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('tells the user when the live stream degraded to polling', () => {
    jobs.pushJob(jobFixture());
    jobs.connection.set('polling');
    const element = detect();
    expect(element.textContent).toContain('polling the API for progress');
  });

  it('tells the user when contact with the API was lost', () => {
    jobs.pushJob(jobFixture());
    jobs.connection.set('error');
    const element = detect();
    expect(element.textContent).toContain('Lost contact with the API');
  });

  it('hides the progress bar once the job is terminal', () => {
    jobs.pushJob(completedJob());
    const element = detect();
    expect(element.querySelector('[data-testid="progress-percent"]')).toBeNull();
  });
});
