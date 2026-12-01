import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal, viewChild } from '@angular/core';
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
import { explainError, supportReference } from '../../shared/errors';

/**
 * The whole product on one page: hero input, result workspace, supported platforms, how it works
 * and the FAQ. Inspection and job creation live here; children stay presentational.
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
  private readonly destroyRef = inject(DestroyRef);
  readonly platformService = inject(PlatformService);
  readonly jobs = inject(JobService);

  readonly inspector = viewChild(MediaInspectorComponent);

  readonly inspecting = signal(false);
  readonly inspection = signal<MediaInspection | null>(null);
  readonly inspectError = signal<ApiRequestError | null>(null);
  readonly lastUrl = signal<string | null>(null);

  readonly preparing = computed(() => this.jobs.creating());
  readonly hasJob = computed(() => this.jobs.job() !== null);
  /** A job that has not reached a final state yet — during this time the chooser is hidden. */
  readonly activeJob = computed(() => {
    const job = this.jobs.job();
    return !!job && !['completed', 'failed', 'cancelled'].includes(job.status);
  });
  /** The preview and format chooser only make sense when no download is running. */
  readonly showWorkbench = computed(() => this.inspection() !== null && !this.activeJob());
  readonly hasWorkspace = computed(
    () => this.inspecting() || this.inspection() !== null || this.inspectError() !== null || this.hasJob(),
  );
  readonly failure = computed(() => (this.inspectError() ? explainError(this.inspectError()) : null));
  readonly supportRef = computed(() => supportReference(this.inspectError()));

  private inspectionSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.platformService.load();
    // A reload during a download must not lose the job: the server keeps it for its TTL.
    this.jobs.restoreIfPresent();
    this.destroyRef.onDestroy(() => this.inspectionSubscription?.unsubscribe());
  }

  onInspect(url: string): void {
    if (this.inspecting()) return;
    this.inspecting.set(true);
    this.inspectError.set(null);
    this.lastUrl.set(url);
    this.jobs.reset();
    this.scrollToWorkspace();

    this.inspectionSubscription?.unsubscribe();
    this.inspectionSubscription = this.media.inspect(url).subscribe({
      next: (inspection) => {
        this.inspection.set(inspection);
        this.inspecting.set(false);
        if (!inspection.downloadable) {
          this.notifications.warning(
            'Nothing to download here',
            inspection.limitations[0] ?? 'This post does not include a downloadable video.',
          );
        }
      },
      error: (error: unknown) => {
        const apiError =
          error instanceof ApiRequestError ? error : new ApiRequestError('Inspection failed.', 'UNKNOWN', 0);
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
      next: () => this.scrollToJob(),
      error: (error: unknown) => {
        const apiError = error as ApiRequestError;
        const friendly = explainError(apiError);
        this.notifications.error(friendly.title, friendly.message);
      },
    });
  }

  onRetryInspect(): void {
    const url = this.lastUrl();
    if (url) this.onInspect(url);
  }

  /** Clears the result and puts the cursor back in the link field. */
  onChangeLink(): void {
    this.inspectionSubscription?.unsubscribe();
    this.inspection.set(null);
    this.inspectError.set(null);
    this.inspecting.set(false);
    this.jobs.reset();
    this.inspector()?.clear();
    this.scrollToTop();
    this.inspector()?.focus();
  }

  scrollToWorkspace(): void {
    if (typeof document === 'undefined') return;
    const workspace = document.getElementById('workspace');
    if (workspace && typeof workspace.scrollIntoView === 'function') {
      workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  private scrollToJob(): void {
    if (typeof document === 'undefined') return;
    const job = document.getElementById('job');
    if (job && typeof job.scrollIntoView === 'function') {
      job.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  private scrollToTop(): void {
    if (typeof document === 'undefined') return;
    const hero = document.getElementById('home');
    if (hero && typeof hero.scrollIntoView === 'function') {
      hero.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}
