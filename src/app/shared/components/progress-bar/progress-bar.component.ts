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
      <div class="fill" [style.width.%]="indeterminate() ? 25 : percent()"></div>
    </div>
  `,
  styles: `
    .track {
      position: relative;
      width: 100%;
      height: 6px;
      background: var(--md-surface-hover);
      border-radius: var(--md-radius-pill);
      overflow: hidden;
    }

    .fill {
      height: 100%;
      border-radius: inherit;
      background: linear-gradient(90deg, var(--md-accent-press), var(--md-accent));
      transition: width var(--md-duration-slow) var(--md-ease-out);
    }

    .track.is-indeterminate .fill {
      animation: md-indeterminate 1.5s var(--md-ease) infinite;
    }

    @keyframes md-indeterminate {
      0% {
        transform: translateX(-120%);
      }
      100% {
        transform: translateX(420%);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .track.is-indeterminate .fill {
        animation: none;
        width: 100%;
        opacity: 0.35;
      }
    }
  `,
})
export class ProgressBarComponent {
  readonly percent = input.required<number>();
  readonly label = input('Download progress');

  readonly indeterminate = computed(() => !Number.isFinite(this.percent()) || this.percent() <= 0);
}
