import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { JobStatus } from '../../../models/job.model';
import { STAGE_LABELS, stageIndex } from '../../format';

interface StageStep {
  status: JobStatus;
  label: string;
  state: 'done' | 'current' | 'pending' | 'skipped';
}

/**
 * Renders the real pipeline stages and marks which ones the server has actually reached.
 * The `skipped` state is used when a mux step never applied to the chosen format.
 */
@Component({
  selector: 'md-stage-track',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="stages" [attr.data-state]="status()">
      @for (step of steps(); track step.status) {
        <li class="stage" [attr.data-state]="step.state">
          <span class="stage__marker" aria-hidden="true"></span>
          <span class="stage__label">{{ step.label }}</span>
        </li>
      }
    </ol>
  `,
  styles: `
    .stages {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: minmax(0, 1fr);
      gap: 0.25rem;
      align-items: start;
    }

    .stage {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      min-width: 0;
    }

    .stage__marker {
      position: relative;
      height: 2px;
      width: 100%;
      background: var(--md-line);
      transition: background-color var(--md-duration) var(--md-ease);
    }

    .stage__label {
      font-family: var(--md-font-mono);
      font-size: 0.5625rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--md-faint);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .stage[data-state='done'] .stage__marker { background: var(--md-ink); }
    .stage[data-state='done'] .stage__label { color: var(--md-muted); }

    .stage[data-state='current'] .stage__marker { background: var(--md-accent); }
    .stage[data-state='current'] .stage__label { color: var(--md-accent); font-weight: 600; }

    .stage[data-state='skipped'] .stage__marker {
      background: repeating-linear-gradient(90deg, var(--md-line) 0 3px, transparent 3px 6px);
    }

    .stages[data-state='failed'] .stage[data-state='current'] .stage__marker { background: var(--md-danger); }
    .stages[data-state='failed'] .stage[data-state='current'] .stage__label { color: var(--md-danger); }

    @media (max-width: 640px) {
      .stage__label { font-size: 0.5rem; }
      .stage:nth-child(even) .stage__label { display: none; }
    }
  `,
})
export class StageTrackComponent {
  readonly status = input.required<JobStatus>();
  readonly includesMerging = input(false);

  private readonly sequence: JobStatus[] = [
    'queued',
    'validating',
    'inspecting',
    'downloading',
    'processing',
    'merging',
    'verifying',
    'completed',
  ];

  readonly steps = computed<StageStep[]>(() => {
    const current = this.status();
    const currentIndex = stageIndex(current);
    const failed = current === 'failed' || current === 'cancelled';
    const withMerging = this.includesMerging();

    return this.sequence
      .filter((status) => withMerging || status !== 'merging')
      .map((status) => {
        const index = stageIndex(status);
        let state: StageStep['state'];
        if (failed && status === 'completed') state = 'pending';
        else if (index < currentIndex) state = status === 'merging' && !withMerging ? 'skipped' : 'done';
        else if (index === currentIndex) state = failed ? 'current' : 'current';
        else state = 'pending';
        return { status, label: STAGE_LABELS[status], state };
      });
  });
}
