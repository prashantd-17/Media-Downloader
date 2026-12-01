import { JsonPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { ProgressBarComponent } from '../../shared/components/progress-bar/progress-bar.component';
import { StageTrackComponent } from '../../shared/components/stage-track/stage-track.component';
import { JobService } from '../../core/services/job.service';
import { NotificationService } from '../../core/services/notification.service';
import { formatBytes, formatDateTime, formatDuration, formatRelativeExpiry } from '../../shared/format';
import { ApiRequestError } from '../../models/api-response.model';

/**
 * Job panel. Everything displayed here mirrors server state: stage, percentage, byte counts,
 * verification results and errors. The component never advances progress on its own.
 */
@Component({
  selector: 'md-download-manager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [JsonPipe, IconComponent, ProgressBarComponent, StageTrackComponent],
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
  readonly percent = computed(() => this.job()?.progress.percent ?? 0);
  readonly failed = computed(() => this.job()?.status === 'failed');
  readonly cancelled = computed(() => this.job()?.status === 'cancelled');
  readonly completed = computed(() => this.job()?.status === 'completed');
  readonly includesMerging = computed(() => this.jobs.job()?.format?.kind === 'video+audio');
  readonly expiryLabel = computed(() => formatRelativeExpiry(this.jobs.job()?.expiresAt, this.now()));
  readonly connectionNote = computed(() => {
    switch (this.jobs.connection()) {
      case 'polling':
        return 'Live stream unavailable — polling the API for progress.';
      case 'error':
        return 'Lost contact with the API. Refresh the job to continue tracking it.';
      default:
        return null;
    }
  });

  bytes = formatBytes;
  duration = formatDuration;
  dateTime = formatDateTime;

  ngOnInit(): void {
    // Restore an in-flight job after a reload; harmless when there is nothing to restore.
    this.jobs.restoreIfPresent();
    const timer = setInterval(() => this.now.set(Date.now()), 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  cancel(): void {
    this.jobs.cancel().subscribe({
      next: () => this.notifications.info('Job cancelled.', 'Temporary files were removed.'),
      error: (error: unknown) => {
        const apiError = error as ApiRequestError;
        this.notifications.error('Could not cancel the job.', apiError?.message);
      },
    });
  }

  download(): void {
    if (this.downloading()) return;
    this.downloading.set(true);
    this.jobs.download().subscribe({
      next: (blob) => {
        const fileName = this.job()?.output?.fileName ?? 'mediadock-media';
        this.jobs.saveBlob(blob, fileName);
        this.downloading.set(false);
        this.notifications.success('Download started.', fileName);
      },
      error: (error: unknown) => {
        const apiError = error as ApiRequestError;
        this.downloading.set(false);
        this.notifications.error('The file could not be downloaded.', apiError?.message);
      },
    });
  }

  retry(): void {
    this.jobs.reset();
  }
}
