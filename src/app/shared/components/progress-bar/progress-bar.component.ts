import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * Progress indicator driven by a server-provided percentage.
 * When the server has no measurable percentage yet, it renders an indeterminate bar — it never
 * animates a fake value towards 100%.
 */
@Component({
  selector: 'md-progress-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="track"
      role="progressbar"
      [attr.aria-valuemin]="0"
      [attr.aria-valuemax]="100"
      [attr.aria-valuenow]="indeterminate() ? null : percent()"
      [attr.aria-valuetext]="indeterminate() ? 'In progress' : percent() + '% complete'"
      [attr.aria-label]="label()"
      [class.is-indeterminate]="indeterminate()"
    >
      <div class="fill" [style.width.%]="indeterminate() ? 30 : percent()"></div>
    </div>
  `,
  styles: `
    .track {
      position: relative;
      width: 100%;
      height: 4px;
      background: var(--md-surface-sunken);
      border-radius: 999px;
      overflow: hidden;
    }

    .fill {
      height: 100%;
      background: var(--md-accent);
      border-radius: inherit;
      transition: width var(--md-duration-slow) var(--md-ease);
    }

    .track.is-indeterminate .fill {
      animation: slide 1.4s var(--md-ease) infinite;
    }

    @keyframes slide {
      0% { transform: translateX(-40%); }
      100% { transform: translateX(340%); }
    }

    @media (prefers-reduced-motion: reduce) {
      .track.is-indeterminate .fill { animation: none; width: 100%; opacity: 0.4; }
    }
  `,
})
export class ProgressBarComponent {
  readonly percent = input.required<number>();
  readonly label = input('Processing progress');

  readonly indeterminate = computed(() => !Number.isFinite(this.percent()) || this.percent() <= 0);
}
