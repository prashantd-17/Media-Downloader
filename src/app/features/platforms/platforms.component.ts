import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PlatformService } from '../../core/services/platform.service';
import { ProviderCapabilities } from '../../models/media.model';

interface PlatformCard {
  platform: string;
  name: string;
  icon: 'youtube' | 'instagram';
  description: string;
  /** What a person can actually get from this platform right now. */
  formats: string[];
  state: 'ready' | 'limited' | 'unknown';
  stateLabel: string;
}

/**
 * Supported platforms, described by what the backend can really do on this deployment.
 * If an adapter cannot download, the card says so instead of advertising a capability.
 */
@Component({
  selector: 'md-platforms',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  templateUrl: './platforms.component.html',
  styleUrl: './platforms.component.scss',
})
export class PlatformsComponent {
  readonly platformService = inject(PlatformService);

  readonly cards = computed<PlatformCard[]>(() => this.platformService.providers().map((provider) => this.toCard(provider)));

  readonly loading = computed(() => this.platformService.loading() && !this.platformService.health());
  readonly failed = computed(() => this.platformService.failed());

  retry(): void {
    this.platformService.load(true);
  }

  private toCard(capability: ProviderCapabilities): PlatformCard {
    const isYouTube = capability.platform === 'youtube';
    const ready = capability.download;

    const formats: string[] = [];
    if (ready) {
      formats.push('Video with sound');
      if (capability.audioOnly) formats.push('Audio only');
    }

    return {
      platform: capability.platform,
      name: capability.displayName,
      icon: isYouTube ? 'youtube' : 'instagram',
      description: isYouTube
        ? 'Videos and Shorts, in whichever quality the video itself offers.'
        : 'Public posts and reels. Private accounts and stories are never accessed.',
      formats,
      state: ready ? 'ready' : capability.metadata ? 'limited' : 'unknown',
      stateLabel: ready ? 'Downloads on' : capability.metadata ? 'Viewing only' : 'Not available',
    };
  }
}
