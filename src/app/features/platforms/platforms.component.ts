import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PlatformService } from '../../core/services/platform.service';
import { ProviderCapabilities } from '../../models/media.model';
import { CapabilityStatus, ProviderCapabilityReport } from '../../models/health.model';
import { formatBytes } from '../../shared/format';

interface PlatformCard {
  platform: string;
  name: string;
  icon: 'youtube' | 'instagram';
  tagline: string;
  capabilities: ProviderCapabilities | null;
  state: 'ready' | 'metadata-only' | 'unavailable' | 'unknown';
  stateLabel: string;
  rows: { label: string; value: string; ok: boolean | null }[];
  notes: string[];
}

/**
 * Capability matrix. Every badge is derived from `/api/health`, so the page can never advertise a
 * capability the backend does not have on this deployment.
 */
@Component({
  selector: 'md-platforms',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <section class="platforms md-page" id="platforms" aria-labelledby="md-platforms-heading">
      <header class="platforms__header">
        <p class="md-eyebrow">01 — Coverage</p>
        <h2 class="platforms__title" id="md-platforms-heading">Supported platforms</h2>
        <p class="platforms__intro">
          Capability, not marketing. These badges are read live from the running API: if an adapter
          cannot resolve streams on this deployment, the interface says so.
        </p>
      </header>

      @if (platformService.loading() && !platformService.health()) {
        <div class="platforms__grid">
          @for (placeholder of [1, 2]; track placeholder) {
            <div class="card card--skeleton">
              <div class="md-skeleton" style="width: 3rem; height: 3rem"></div>
              <div class="md-skeleton" style="width: 60%; height: 1.1rem; margin-top: 1rem"></div>
              <div class="md-skeleton" style="width: 90%; height: 0.8rem; margin-top: 0.6rem"></div>
              <div class="md-skeleton" style="width: 80%; height: 0.8rem; margin-top: 0.4rem"></div>
            </div>
          }
        </div>
      } @else if (platformService.failed()) {
        <div class="platforms__error" role="status">
          <md-icon name="alert" [size]="16" />
          <div>
            <p>The capability report could not be loaded.</p>
            <button type="button" class="md-button md-button--ghost" (click)="retry()">
              <md-icon name="refresh" [size]="14" /> Retry
            </button>
          </div>
        </div>
      } @else {
        <div class="platforms__grid">
          @for (card of cards(); track card.platform) {
            <article class="card" [attr.data-state]="card.state" [attr.data-testid]="'platform-' + card.platform">
              <div class="card__top">
                <span class="card__icon"><md-icon [name]="card.icon" [size]="20" /></span>
                <div class="card__identity">
                  <h3 class="card__name">{{ card.name }}</h3>
                  <p class="card__tagline">{{ card.tagline }}</p>
                </div>
                <span
                  class="md-tag"
                  [class.md-tag--success]="card.state === 'ready'"
                  [class.md-tag--warning]="card.state === 'metadata-only' || card.state === 'unavailable'"
                >{{ card.stateLabel }}</span>
              </div>

              <dl class="card__rows">
                @for (row of card.rows; track row.label) {
                  <div>
                    <dt>{{ row.label }}</dt>
                    <dd>
                      <md-icon
                        [name]="row.ok === true ? 'check' : row.ok === false ? 'close' : 'info'"
                        [size]="12"
                        [class.card__ok]="row.ok === true"
                        [class.card__no]="row.ok === false"
                      />
                      {{ row.value }}
                    </dd>
                  </div>
                }
              </dl>

              @if (card.notes.length) {
                <ul class="card__notes">
                  @for (note of card.notes; track note) {
                    <li>{{ note }}</li>
                  }
                </ul>
              }
            </article>
          }
        </div>
      }

      <p class="platforms__limits md-mono">
        Server limits ·
        max {{ formatBytes(platformService.health()?.limits?.maxFileSizeBytes) }} per file ·
        {{ platformService.health()?.limits?.concurrency ?? 1 }} concurrent job{{ (platformService.health()?.limits?.concurrency ?? 1) === 1 ? '' : 's' }} ·
        temp files kept {{ tempWindowLabel() }}
      </p>
    </section>
  `,
  styleUrl: './platforms.component.scss',
})
export class PlatformsComponent {
  readonly platformService = inject(PlatformService);

  readonly cards = computed<PlatformCard[]>(() => {
    const capabilities = this.platformService.providers();
    const report = this.platformService.health()?.capabilities;
    return capabilities.map((capability) =>
      this.toCard(capability, report?.providers.find((entry) => entry.platform === capability.platform) ?? null),
    );
  });

  readonly summary = computed(() => this.platformService.health()?.capabilities?.summary ?? null);

  formatBytes = formatBytes;

  readonly tempWindowLabel = computed(() => {
    const ttl = this.platformService.health()?.limits?.jobTtlMs;
    if (!ttl) return 'for a limited time';
    return `${Math.round(ttl / 60_000)} min`;
  });

  retry(): void {
    this.platformService.load(true);
  }

  private dimensionRow(label: string, status: CapabilityStatus, _report: ProviderCapabilityReport): { label: string; value: string; ok: boolean | null } {
    const words = status.replace(/_/g, ' ');
    return {
      label,
      value: words.charAt(0).toUpperCase() + words.slice(1),
      ok: status === 'ready' ? true : status === 'not_supported' ? null : false,
    };
  }

  /** Maps the five server states onto the three visual states the cards use. */
  private stateFor(report: ProviderCapabilityReport | null, capability: ProviderCapabilities): PlatformCard['state'] {
    if (report) {
      if (report.dimensions.download === 'ready') return 'ready';
      if (report.status === 'temporarily_unavailable' || report.status === 'configuration_error') return 'unavailable';
      return capability.metadata ? 'metadata-only' : 'unavailable';
    }
    return capability.download ? 'ready' : capability.metadata ? 'metadata-only' : 'unavailable';
  }

  private toCard(capability: ProviderCapabilities, report: ProviderCapabilityReport | null = null): PlatformCard {
    const isYouTube = capability.platform === 'youtube';
    const canDownload = capability.download;
    const state = this.stateFor(report, capability);
    const stateLabel = report
      ? report.statusLabel.toLowerCase()
      : canDownload
        ? 'downloads ready'
        : capability.metadata
          ? 'descriptions only'
          : 'not available';

    return {
      platform: capability.platform,
      name: capability.displayName,
      icon: isYouTube ? 'youtube' : 'instagram',
      tagline: isYouTube
        ? 'Links are described for free; downloads work when this server has downloads enabled.'
        : 'Public posts and reels, with no sign-in and no scraping. Private content is never accessed.',
      capabilities: capability,
      state,
      stateLabel,
      rows: report
        ? [
          this.dimensionRow('Reading media details', report.metadata ? 'ready' : 'not_supported', report),
          this.dimensionRow('Finding formats', report.dimensions.formatDiscovery, report),
          this.dimensionRow('Downloading', report.dimensions.download, report),
          this.dimensionRow('Preparing the file', report.dimensions.processing, report),
          this.dimensionRow('Checking the result', report.dimensions.verification, report),
        ]
        : [
          {
            label: 'Media details',
            value: capability.metadata ? 'available' : 'not available',
            ok: capability.metadata,
          },
          {
            label: 'Format options',
            value: capability.formatDiscovery ? 'available' : 'not available',
            ok: capability.formatDiscovery,
          },
          {
            label: 'Downloading',
            value: canDownload ? 'available' : 'not available',
            ok: canDownload,
          },
        ],
      notes: report?.notes ?? capability.limitations,
    };
  }
}
