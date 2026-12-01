import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { ProgressBarComponent } from '../../shared/components/progress-bar/progress-bar.component';
import { StageTrackComponent } from '../../shared/components/stage-track/stage-track.component';
import { JobService } from '../../core/services/job.service';
import { NotificationService } from '../../core/services/notification.service';
import { formatBytes, formatDuration, formatRelativeExpiry } from '../../shared/format';
import { explainError, supportReference } from '../../shared/errors';
import { ApiRequestError } from '../../models/api-response.model';

/**
 * Everything that happens after "Download": live progress, the failure explanation, and the
 * finished file. Every number and every state comes from the server — this component never
 * advances progress on its own or offers a file the server has not verified.
 */
@Component({
  selector: 'md-download-manager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, ProgressBarComponent, StageTrackComponent],
  templateUrl: './download-manager.component.html',
  styleUrl: './download-manager.component.scss',
})
export class DownloadManagerComponent implements OnInit {
  readonly jobs = inject(JobService);
  private readonly notifications = inject(NotificationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly downloading = signal(false);
  readonly now = signal(Date.now());

  readonly job = this.jobs.job;
  readonly hasJob = computed(() => this.job() !== null);

  readonly active = computed(() => {
    const status = this.job()?.status;
    return !!status && !['completed', 'failed', 'cancelled'].includes(status);
  });
  readonly completed = computed(() => this.job()?.status === 'completed');
  readonly failed = computed(() => this.job()?.status === 'failed');
  readonly cancelled = computed(() => this.job()?.status === 'cancelled');

  readonly percent = computed(() => this.job()?.progress?.percent ?? 0);
  readonly receivedBytes = computed(() => this.job()?.progress?.bytes ?? null);
  readonly statusLabel = computed(() => {
    if (this.completed()) return 'Ready';
    if (this.failed()) return 'Not completed';
    if (this.cancelled()) return 'Cancelled';
    return 'In progress';
  });

  readonly title = computed(() => this.job()?.title || 'Your download');
  readonly qualityLabel = computed(() => {
    const format = this.job()?.format;
    if (!format) return null;
    return format.resolution?.label ?? null;
  });

  /**
   * While the job runs, the requested container can still change (the server decides the final
   * container from the codecs it actually received), so only the quality is shown here.
   */
  readonly progressFormatLine = computed(() => this.qualityLabel());

  /** After completion the container is a fact from the produced file, not a request. */
  readonly resultFormatLine = computed(() => {
    const parts = [this.qualityLabel(), this.job()?.output?.container?.toUpperCase()].filter(Boolean);
    return parts.length ? parts.join(' · ') : null;
  });

  readonly problem = computed(() => (this.failed() ? explainError(this.job()?.error) : null));
  readonly supportRef = computed(() => supportReference(this.job()?.error));

  readonly connectionNote = computed(() => {
    switch (this.jobs.connection()) {
      case 'polling':
        return 'Updating a little slower than usual — your download is still running.';
      case 'error':
        return 'We lost contact with the server. Reload the page to pick the download back up.';
      default:
        return null;
    }
  });

  readonly expiryLabel = computed(() => formatRelativeExpiry(this.job()?.expiresAt, this.now()));

  bytes = formatBytes;
  duration = formatDuration;

  ngOnInit(): void {
    // The page restores an in-flight job on load; this component only reports the timer freshness.
    const timer = setInterval(() => this.now.set(Date.now()), 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  /** Announced to screen readers as soon as a job reaches a final state. */
  readonly finalAnnouncement = computed(() => {
    if (this.completed()) return 'Your download is ready. The file has been checked and can be saved.';
    if (this.failed()) return `Download not completed. ${this.problem()?.message ?? 'Please try again.'}`;
    if (this.cancelled()) return 'Download cancelled. No files were kept.';
    return '';
  });

  cancel(): void {
    this.jobs.cancel().subscribe({
      next: () => this.notifications.info('Download cancelled', 'Nothing was saved. You can start again.'),
      error: () => this.notifications.error('That download could not be cancelled', 'Please try again.'),
    });
  }

  download(): void {
    if (this.downloading()) return;
    this.downloading.set(true);
    this.jobs.download().subscribe({
      next: (blob) => {
        const fileName = this.job()?.output?.fileName ?? 'mediadock-download';
        this.jobs.saveBlob(blob, fileName);
        this.downloading.set(false);
        this.notifications.success('Saving your file', fileName);
      },
      error: (error: unknown) => {
        const friendly = explainError(error instanceof ApiRequestError ? error : null);
        this.downloading.set(false);
        this.notifications.error(friendly.title, friendly.message);
      },
    });
  }

  retry(): void {
    this.jobs.reset();
    this.scrollToHero();
  }

  /** "Download another" starts over: same page, empty link field, ready for a new URL. */
  startAnother(): void {
    this.jobs.reset();
    this.scrollToHero();
  }

  private scrollToHero(): void {
    if (typeof document === 'undefined') return;
    const hero = document.getElementById('home');
    hero?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }
}
