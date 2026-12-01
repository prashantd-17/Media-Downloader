import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { MediaInspection } from '../../models/media.model';
import { formatBytes, formatDuration, sizeLabel } from '../../shared/format';

/** Metadata panel: only fields the backend actually returned are shown. */
@Component({
  selector: 'md-media-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  templateUrl: './media-preview.component.html',
  styleUrl: './media-preview.component.scss',
})
export class MediaPreviewComponent {
  readonly inspection = input.required<MediaInspection>();

  readonly thumbnailFailed = signal(false);
  readonly showLimitations = signal(false);

  readonly hasThumbnail = computed(() => Boolean(this.inspection().thumbnail) && !this.thumbnailFailed());
  readonly layout = computed(() => this.inspection().platform === 'instagram' ? 'portrait' : 'landscape');
  readonly kindLabel = computed(() => {
    const kind = this.inspection().kind;
    return kind.charAt(0).toUpperCase() + kind.slice(1);
  });
  readonly estimatedLargest = computed(() => {
    const all = [...this.inspection().formats, ...this.inspection().audioOptions];
    const largest = all.reduce<number | null>((max, format) => {
      if (format.fileSizeBytes === null) return max;
      return max === null ? format.fileSizeBytes : Math.max(max, format.fileSizeBytes);
    }, null);
    return largest;
  });

  duration = formatDuration;
  bytes = formatBytes;
  size = sizeLabel;

  onThumbnailError(): void {
    this.thumbnailFailed.set(true);
  }

  toggleLimitations(): void {
    this.showLimitations.update((open) => !open);
  }
}
