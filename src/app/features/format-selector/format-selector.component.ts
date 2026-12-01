import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { MediaInspection } from '../../models/media.model';
import { MediaFormat } from '../../models/format.model';
import {
  formatCtaLabel,
  formatOptionSubtitle,
  formatQuality,
  formatSizeText,
  formatSummaryLine,
  formatUnavailableReason,
} from '../../shared/format';

type Tab = 'video' | 'audio';

/**
 * Format chooser.
 *
 * It renders exactly the options the server reported — there is no client-side quality ladder, no
 * invented resolution and no size that the source did not provide. Selection is a real radio group:
 * whole cards are clickable, arrow keys move between them, and options the server marked as
 * unavailable are shown but cannot be chosen.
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

  readonly canPrepare = computed(() => Boolean(this.selected()?.downloadable) && this.inspection().capabilities.canCreateJob);

  readonly summaryLine = computed(() => {
    const format = this.selected();
    return format ? formatSummaryLine(format) : 'Choose an option to continue.';
  });

  readonly ctaLabel = computed(() => {
    const format = this.selected();
    return format ? formatCtaLabel(format) : 'Download';
  });

  readonly preparedLabel = computed(() => (this.preparing() ? 'Starting…' : this.ctaLabel()));

  readonly prepareBlockedReason = computed(() => {
    const inspection = this.inspection();
    if (!inspection.capabilities.download) {
      return `Downloads from ${inspection.platformLabel} are switched off on this server right now.`;
    }
    if (!this.selected()) return 'Choose a format above to continue.';
    if (!this.selected()?.downloadable) return 'That option is too large for this server.';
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
    if (inspection.audioOptions.length > 0 && inspection.formats.length === 0) this.activeTab.set('audio');
  });

  setTab(tab: Tab): void {
    this.activeTab.set(tab);
    // Keep a valid selection when switching: prefer the first available option in the new tab.
    const current = this.selected();
    const inTab = this.visibleFormats();
    if (current && inTab.some((format) => format.id === current.id)) return;
    const firstAvailable = inTab.find((format) => format.downloadable);
    if (firstAvailable) this.select(firstAvailable);
  }

  select(format: MediaFormat): void {
    if (!format.downloadable) return;
    this.selectedId.set(format.id);
  }

  onPrepare(): void {
    const format = this.selected();
    if (format && this.canPrepare() && !this.preparing()) this.prepare.emit(format);
  }

  /** Left/right arrows move between the two tabs, as in any tab list. */
  onTabKeydown(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next: Tab = event.key === 'ArrowLeft' || event.key === 'Home' ? 'video' : 'audio';
    this.setTab(next);
    const target = (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(
      next === 'video' ? '[data-testid="tab-video"]' : '[data-testid="tab-audio"]',
    );
    target?.focus();
  }

  /** Arrow keys move through the options like a native radio group. */
  onKeydown(event: KeyboardEvent, index: number): void {
    const formats = this.visibleFormats();
    if (formats.length === 0) return;
    let next = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % formats.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + formats.length) % formats.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = formats.length - 1;
    if (next < 0) return;

    event.preventDefault();
    // Skip options that cannot be chosen so focus never lands on a dead card.
    for (let step = 0; step < formats.length; step += 1) {
      const candidate = formats[(next + step) % formats.length];
      if (candidate.downloadable) {
        this.select(candidate);
        const node = (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(
          `[data-format-id="${candidate.id}"]`,
        );
        node?.focus();
        return;
      }
    }
  }

  quality = formatQuality;
  subtitle = formatOptionSubtitle;
  size = formatSizeText;
  unavailable = formatUnavailableReason;

  ariaLabel(format: MediaFormat): string {
    const parts = [formatQuality(format), formatOptionSubtitle(format), formatSizeText(format)];
    const reason = formatUnavailableReason(format);
    if (reason) parts.push(reason);
    return parts.join(', ');
  }
}
