import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PlatformService } from '../../core/services/platform.service';
import { ProviderCapabilities } from '../../models/media.model';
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
    return capabilities.map((capability) => this.toCard(capability));
  });

  formatBytes = formatBytes;

  readonly tempWindowLabel = computed(() => {
    const ttl = this.platformService.health()?.limits?.jobTtlMs;
    if (!ttl) return 'for a limited time';
    return `${Math.round(ttl / 60_000)} min`;
  });

  retry(): void {
    this.platformService.load(true);
  }

  private toCard(capability: ProviderCapabilities): PlatformCard {
    const isYouTube = capability.platform === 'youtube';
    const canDownload = capability.download;
    const state: PlatformCard['state'] = canDownload
      ? 'ready'
      : capability.metadata
        ? 'metadata-only'
        : 'unavailable';
    const stateLabel = canDownload ? 'processing ready' : capability.metadata ? 'metadata only' : 'not configured';

    return {
      platform: capability.platform,
      name: capability.displayName,
      icon: isYouTube ? 'youtube' : 'instagram',
      tagline: isYouTube
        ? 'Public metadata always; stream processing when the server has the media engine enabled.'
        : 'Metadata via the official oEmbed API when configured. Streams are not offered at all.',
      capabilities: capability,
      state,
      stateLabel,
      rows: [
        {
          label: 'Metadata',
          value: capability.metadata ? `via ${capability.metadataSource}` : 'not available',
          ok: capability.metadata,
        },
        {
          label: 'Format discovery',
          value: capability.formatDiscovery ? 'live from source' : 'not exposed by an authorized API',
          ok: capability.formatDiscovery,
        },
        {
          label: 'Video + audio muxing',
          value: capability.merge ? 'server-side (FFmpeg)' : 'unavailable',
          ok: capability.merge,
        },
        {
          label: 'Audio-only output',
          value: capability.audioOnly ? 'supported' : 'unavailable',
          ok: capability.audioOnly,
        },
      ],
      notes: capability.limitations,
    };
  }
}
