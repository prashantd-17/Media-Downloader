import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { MediaInspection } from '../../models/media.model';
import { formatDuration } from '../../shared/format';

/** What the link actually is: thumbnail, title, creator and length. Nothing technical. */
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

  readonly hasThumbnail = computed(() => Boolean(this.inspection().thumbnail) && !this.thumbnailFailed());
  readonly layout = computed(() => (this.inspection().platform === 'instagram' ? 'portrait' : 'landscape'));
  readonly kindLabel = computed(() => (this.inspection().kind === 'audio' ? 'Audio' : 'Video'));
  readonly blockedReason = computed(
    () => this.inspection().limitations[0] || 'This post does not include a downloadable video.',
  );

  duration = formatDuration;

  onThumbnailError(): void {
    this.thumbnailFailed.set(true);
  }
}
