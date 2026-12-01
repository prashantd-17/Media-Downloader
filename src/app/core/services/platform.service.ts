import { Injectable, computed, inject, signal } from '@angular/core';
import { MediaService } from './media.service';
import { HealthReport } from '../../models/health.model';
import { PlatformId, ProviderCapabilities } from '../../models/media.model';

/**
 * Platform metadata shown in the UI is derived from `/api/health`, i.e. from what the backend can
 * actually do. A platform is never displayed as downloadable if its adapter is not available.
 */
@Injectable({ providedIn: 'root' })
export class PlatformService {
  private readonly media = inject(MediaService);

  readonly health = signal<HealthReport | null>(null);
  readonly loading = signal(false);
  readonly failed = signal(false);

  readonly providers = computed<ProviderCapabilities[]>(() =>
    (this.health()?.providers ?? []).filter((provider) => provider.platform !== 'fixture' && provider.platform !== 'stub'),
  );

  readonly engineAvailable = computed(() => this.health()?.checks.mediaEngine.available === true);
  readonly status = computed(() => this.health()?.status ?? null);

  load(force = false): void {
    if (this.loading()) return;
    if (this.health() && !force) return;
    this.loading.set(true);
    this.failed.set(false);
    this.media.health(force).subscribe({
      next: (report) => {
        this.health.set(report);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
  }

  capabilitiesFor(platform: PlatformId): ProviderCapabilities | null {
    return this.providers().find((provider) => provider.platform === platform) ?? null;
  }

  /** Best-effort platform identification for instant UI feedback while typing. */
  detect(url: string): PlatformId | null {
    const host = safeHost(url);
    if (!host) return null;
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtube-nocookie.com'].some((h) => host === h || host.endsWith(`.${h}`))) {
      return 'youtube';
    }
    if (['instagram.com', 'www.instagram.com', 'instagr.am'].some((h) => host === h || host.endsWith(`.${h}`))) {
      return 'instagram';
    }
    return null;
  }
}

function safeHost(url: string): string | null {
  try {
    return new URL(url.trim()).hostname.toLowerCase();
  } catch {
    return null;
  }
}
