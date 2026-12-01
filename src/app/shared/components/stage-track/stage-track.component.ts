import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { JobStatus } from '../../../models/job.model';

type StepState = 'done' | 'current' | 'pending' | 'failed';

interface Step {
  label: string;
  state: StepState;
}

/**
 * The six states a download visibly goes through. Each one maps to real server stages — nothing
 * here advances on its own, and the last one only appears when the server says the file is verified.
 */
const STEP_LABELS = [
  'Preparing your download',
  'Finding the selected quality',
  'Downloading your media',
  'Preparing your file',
  'Checking your file',
  'Download ready',
] as const;

const STEP_FOR_STATUS: Record<JobStatus, number> = {
  queued: 0,
  validating: 0,
  inspecting: 1,
  downloading: 2,
  processing: 3,
  merging: 3,
  verifying: 4,
  completed: 5,
  failed: 0,
  cancelled: 0,
};

@Component({
  selector: 'md-stage-track',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <p class="md-sr-only" role="status" aria-live="polite">{{ announcement() }}</p>
    <ol class="steps" [attr.data-state]="status()">
      @for (step of steps(); track step.label) {
        <li class="step" [attr.data-state]="step.state">
          <span class="step__marker" aria-hidden="true">
            @if (step.state === 'done') {
              <md-icon name="check" [size]="11" />
            } @else if (step.state === 'failed') {
              <md-icon name="close" [size]="10" />
            }
          </span>
          <span class="step__label">{{ step.label }}</span>
        </li>
      }
    </ol>
  `,
  styles: `
    .steps {
      display: grid;
      gap: 0.1rem;
    }

    .step {
      position: relative;
      display: flex;
      align-items: center;
      gap: 0.7rem;
      padding-block: 0.42rem;
      color: var(--md-faint);
      font-size: var(--md-text-sm);
      transition: color var(--md-duration) var(--md-ease);
    }

    /* connector line between markers */
    .step:not(:last-child)::before {
      content: '';
      position: absolute;
      left: 0.53rem;
      top: 1.75rem;
      bottom: -0.2rem;
      width: 1px;
      background: var(--md-line);
    }

    .step__marker {
      display: grid;
      place-items: center;
      flex: none;
      width: 1.1rem;
      height: 1.1rem;
      border-radius: 50%;
      border: 1px solid var(--md-line-strong);
      background: var(--md-surface);
      color: var(--md-accent-ink);
      z-index: 1;
    }

    .step[data-state='done'] {
      color: var(--md-muted);
    }

    .step[data-state='done'] .step__marker {
      background: var(--md-accent);
      border-color: var(--md-accent);
    }

    .step[data-state='current'] {
      color: var(--md-ink);
      font-weight: 500;
    }

    .step[data-state='current'] .step__marker {
      border-color: var(--md-accent);
      background: var(--md-accent-soft);
      box-shadow: 0 0 0 3px var(--md-accent-soft);
      animation: step-pulse 1.6s var(--md-ease) infinite;
    }

    .step[data-state='failed'] {
      color: var(--md-danger);
    }

    .step[data-state='failed'] .step__marker {
      border-color: var(--md-danger);
      background: var(--md-danger-soft);
      color: var(--md-danger);
    }

    @keyframes step-pulse {
      0%,
      100% {
        box-shadow: 0 0 0 3px var(--md-accent-soft);
      }
      50% {
        box-shadow: 0 0 0 6px rgba(58, 223, 166, 0.06);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .step[data-state='current'] .step__marker {
        animation: none;
      }
    }
  `,
})
export class StageTrackComponent {
  readonly status = input.required<JobStatus>();
  /** The server stage in force when the job failed, so the stepper stops on the right row. */
  readonly stage = input<JobStatus | null>(null);

  /** Spoken progress: which step of six the job is on right now. */
  readonly announcement = computed(() => {
    const steps = this.steps();
    const index = steps.findIndex((step) => step.state === 'current' || step.state === 'failed');
    const step = steps[index < 0 ? 0 : index];
    const position = `Step ${(index < 0 ? 0 : index) + 1} of ${steps.length}`;
    return step.state === 'failed' ? `Stopped at: ${step.label}. ${position}.` : `${step.label}. ${position}.`;
  });

  readonly steps = computed<Step[]>(() => {
    const status = this.status();
    const failedHere = STEP_FOR_STATUS[this.stage() ?? status] ?? 0;
    const active = STEP_FOR_STATUS[status] ?? 0;
    const currentIndex = status === 'failed' || status === 'cancelled' ? failedHere : active;

    return STEP_LABELS.map((label, index) => {
      let state: StepState;
      if (index < currentIndex) state = 'done';
      else if (index === currentIndex) state = status === 'failed' ? 'failed' : 'current';
      else state = 'pending';
      return { label, state };
    });
  });
}
