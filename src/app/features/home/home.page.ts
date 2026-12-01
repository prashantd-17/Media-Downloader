import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { MediaInspectorComponent } from '../media-inspector/media-inspector.component';
import { MediaPreviewComponent } from '../media-preview/media-preview.component';
import { FormatSelectorComponent } from '../format-selector/format-selector.component';
import { DownloadManagerComponent } from '../download-manager/download-manager.component';
import { PlatformsComponent } from '../platforms/platforms.component';
import { FaqComponent } from '../faq/faq.component';
import { MediaService } from '../../core/services/media.service';
import { JobService } from '../../core/services/job.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlatformService } from '../../core/services/platform.service';
import { MediaInspection } from '../../models/media.model';
import { MediaFormat } from '../../models/format.model';
import { ApiRequestError } from '../../models/api-response.model';
import { formatBytes } from '../../shared/format';

/**
 * Page shell and the only place where inspection and job creation are triggered.
 * Children stay presentational; services own transport.
 */
@Component({
  selector: 'md-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IconComponent,
    MediaInspectorComponent,
    MediaPreviewComponent,
    FormatSelectorComponent,
    DownloadManagerComponent,
    PlatformsComponent,
    FaqComponent,
  ],
  templateUrl: './home.page.html',
  styleUrl: './home.page.scss',
})
export class HomePage implements OnInit {
  private readonly media = inject(MediaService);
  private readonly notifications = inject(NotificationService);
  readonly platformService = inject(PlatformService);
  private readonly destroyRef = inject(DestroyRef);
  readonly jobs = inject(JobService);

  readonly inspecting = signal(false);
  readonly inspection = signal<MediaInspection | null>(null);
  readonly inspectError = signal<ApiRequestError | null>(null);
  readonly lastUrl = signal<string | null>(null);

  readonly preparing = computed(() => this.jobs.creating());
  readonly downloadManagerVisible = computed(() => this.jobs.job() !== null);
  readonly hasResult = computed(() => this.inspection() !== null);

  /** Plain-language service state — never a binary name or a version string. */
  readonly engineLabel = computed(() => {
    const health = this.platformService.health();
    if (!health) return 'checking service…';
    const report = health.capabilities;
    if (report) {
      if (report.downloadAvailable) return 'downloads ready';
      return 'descriptions only';
    }
    const engine = health.checks?.mediaEngine;
    if (!engine) return 'checking service…';
    if (engine.available) return 'downloads ready';
    return engine.enabled ? 'downloads paused' : 'descriptions only';
  });

  readonly engineReady = computed(() => {
    const report = this.platformService.health()?.capabilities;
    if (report) return report.downloadAvailable;
    return this.platformService.health()?.checks?.mediaEngine?.available === true;
  });

  readonly errorCode = computed(() => this.inspectError()?.code ?? null);

  private inspectionSubscription: Subscription | null = null;

  formatBytes = formatBytes;

  ngOnInit(): void {
    this.platformService.load();
    this.destroyRef.onDestroy(() => this.inspectionSubscription?.unsubscribe());
  }

  onInspect(url: string): void {
    if (this.inspecting()) return;
    this.inspecting.set(true);
    this.inspectError.set(null);
    this.lastUrl.set(url);
    this.jobs.reset();

    this.inspectionSubscription?.unsubscribe();
    this.inspectionSubscription = this.media.inspect(url).subscribe({
      next: (inspection) => {
        this.inspection.set(inspection);
        this.inspecting.set(false);
        if (!inspection.downloadable) {
          this.notifications.warning(
            'This item cannot be processed on this deployment.',
            inspection.limitations[0] ?? 'No downloadable formats were reported by the source.',
          );
        } else {
          this.notifications.success(
            `${inspection.platformLabel} item inspected.`,
            `${inspection.formats.length} video and ${inspection.audioOptions.length} audio option(s) reported.`,
          );
        }
      },
      error: (error: unknown) => {
        const apiError = error instanceof ApiRequestError ? error : new ApiRequestError('Inspection failed.', 'UNKNOWN', 0);
        this.inspecting.set(false);
        this.inspection.set(null);
        this.inspectError.set(apiError);
      },
    });
  }

  onPrepare(format: MediaFormat): void {
    const inspection = this.inspection();
    const url = inspection?.canonicalUrl ?? this.lastUrl();
    if (!url || this.preparing()) return;

    this.jobs.create(url, format.id).subscribe({
      next: () => {
        this.notifications.info('Job queued.', 'Progress below is reported live by the server.');
        this.scrollToWorkspace();
      },
      error: (error: unknown) => {
        const apiError = error as ApiRequestError;
        this.notifications.error(
          'The job could not be started.',
          apiError?.message ?? 'The API rejected the request.',
        );
      },
    });
  }

  onRetryInspect(): void {
    const url = this.lastUrl();
    if (url) this.onInspect(url);
  }

  scrollToWorkspace(): void {
    if (typeof document === 'undefined') return;
    const workspace = document.getElementById('workspace');
    if (workspace && typeof workspace.scrollIntoView === 'function') {
      workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}
