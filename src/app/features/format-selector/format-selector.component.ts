import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { MediaInspection } from '../../models/media.model';
import { FormatKind, MediaFormat } from '../../models/format.model';
import { audioAvailabilityLabel, formatBadges, formatTechnicalDetails, formatTitle, sizeLabel } from '../../shared/format';

type Tab = 'video' | 'audio';

/**
 * Format chooser. It renders exactly the rows the backend reported and refuses to select anything
 * the server marked as not downloadable — there is no client-side quality ladder.
 */
@Component({
  selector: 'md-format-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  templateUrl: './format-selector.component.html',
  styleUrl: './format-selector.component.scss',
})
export class FormatSelectorComponent {
  readonly inspection = input.required<MediaInspection>();
  readonly preparing = input(false);

  readonly formatSelected = output<MediaFormat>();
  readonly prepare = output<MediaFormat>();

  readonly activeTab = signal<Tab>('video');
  readonly selectedId = signal<string | null>(null);

  readonly videoFormats = computed(() => this.inspection().formats);
  readonly audioFormats = computed(() => this.inspection().audioOptions);
  readonly visibleFormats = computed(() => (this.activeTab() === 'video' ? this.videoFormats() : this.audioFormats()));

  readonly selected = computed<MediaFormat | null>(() => {
    const all = [...this.videoFormats(), ...this.audioFormats()];
    return all.find((format) => format.id === this.selectedId()) ?? null;
  });

  readonly canPrepare = computed(() => {
    const format = this.selected();
    return Boolean(format?.downloadable) && this.inspection().capabilities.canCreateJob;
  });

  readonly prepareBlockedReason = computed(() => {
    const inspection = this.inspection();
    if (!inspection.capabilities.download) {
      return `Downloads from ${inspection.platformLabel} are switched off on this server right now.`;
    }
    if (!this.selected()) return 'Choose a format above to continue.';
    if (!this.selected()?.downloadable) return 'That option is beyond what this server can handle.';
    return null;
  });

  private readonly defaultSelection = effect(() => {
    const inspection = this.inspection();
    if (this.selectedId()) return;
    const firstVideo = inspection.formats.find((format) => format.downloadable);
    if (firstVideo) {
      this.activeTab.set('video');
      this.select(firstVideo);
      return;
    }
    const firstAudio = inspection.audioOptions.find((format) => format.downloadable);
    if (firstAudio) {
      this.activeTab.set('audio');
      this.select(firstAudio);
      return;
    }
    if (inspection.audioOptions.length > 0) this.activeTab.set('audio');
  });

  tabFor(kind: FormatKind): Tab {
    return kind === 'audio' ? 'audio' : 'video';
  }

  setTab(tab: Tab): void {
    this.activeTab.set(tab);
  }

  select(format: MediaFormat): void {
    if (!format.downloadable) return;
    this.selectedId.set(format.id);
    this.formatSelected.emit(format);
  }

  onPrepare(): void {
    const format = this.selected();
    if (format && this.canPrepare()) this.prepare.emit(format);
  }

  size = sizeLabel;
  title = formatTitle;
  badges = formatBadges;
  technical = formatTechnicalDetails;
  audioLabel = audioAvailabilityLabel;

  trackById = (_index: number, format: MediaFormat): string => format.id;

  ariaLabel(format: MediaFormat): string {
    const parts = [this.title(format)];
    if (format.fileSizeBytes !== null) parts.push(this.size(format));
    if (format.fileSizeIsEstimate) parts.push('approximate size');
    if (!format.downloadable) parts.push('not available on this server');
    return parts.join(', ');
  }
}
