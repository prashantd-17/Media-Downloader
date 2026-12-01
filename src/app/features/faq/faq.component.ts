import { ChangeDetectionStrategy, Component } from '@angular/core';

interface FaqEntry {
  question: string;
  answer: string;
}

/**
 * Real questions answered plainly — including the limits of what this deployment can do.
 * Uses native <details>/<summary> for keyboard and screen-reader behaviour without extra JS.
 */
@Component({
  selector: 'md-faq',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="faq md-page" id="faq" aria-labelledby="md-faq-heading">
      <div class="faq__layout">
        <header class="faq__header">
          <p class="md-eyebrow">05 — Questions</p>
          <h2 class="faq__title" id="md-faq-heading">Answers, not promises</h2>
          <p class="faq__intro">
            If a platform does not offer an authorized way to obtain a file, MediaDock says so rather
            than working around it.
          </p>
        </header>

        <div class="faq__list">
          @for (entry of entries; track entry.question; let index = $index) {
            <details class="faq__item" [attr.open]="index === 0 ? '' : null">
              <summary class="faq__summary">
                <span class="faq__index md-mono">{{ (index + 1).toString().padStart(2, '0') }}</span>
                <span class="faq__question">{{ entry.question }}</span>
                <span class="faq__chevron" aria-hidden="true"></span>
              </summary>
              <p class="faq__answer">{{ entry.answer }}</p>
            </details>
          }
        </div>
      </div>
    </section>
  `,
  styleUrl: './faq.component.scss',
})
export class FaqComponent {
  readonly entries: FaqEntry[] = [
    {
      question: 'Do I see every resolution a platform has?',
      answer:
        'No, and neither should you. MediaDock lists only the options the source actually returned at inspection time. If a video has no 4K version, no 4K row appears. If the list cannot be resolved at all, the panel says so instead of inventing a ladder.',
    },
    {
      question: 'Why does a format say the picture and sound are combined?',
      answer:
        'Many high-quality videos are stored as two separate streams. When that happens the picture and sound are joined on the server without re-encoding the picture, so nothing loses quality and the timing stays correct. The finished file is checked before you can download it.',
    },
    {
      question: 'Can I download from Instagram?',
      answer:
        'Only when this server has downloads enabled and the post is public. MediaDock never signs in, never uses cookies, and never bypasses a login, age gate or privacy setting — so private posts, stories and members-only content are out of scope. If downloading is switched off on this server, the status page says so instead of failing later.',
    },
    {
      question: 'What happens to my files?',
      answer:
        'Processing happens in a private temporary directory that only your job can address. Files are deleted when the download window expires, when a job fails or is cancelled, and the server sweeps orphaned directories on a timer. Nothing is kept permanently.',
    },
    {
      question: 'Does progress reflect real work?',
      answer:
        'Yes. The percentage comes from bytes that were actually written during transfer and from real timestamps while the file is prepared. If a value cannot be measured, the indicator shows a quiet indeterminate state instead of pretending to advance.',
    },
    {
      question: 'Can this run on a free hosting tier?',
      answer:
        'It can run, but a free instance sleeps, restarts and has ephemeral storage. A restarted worker cannot resume an interrupted job — the job is reported as failed, never as completed. For large files or many concurrent jobs, a paid instance with persistent storage is required; that dependency is documented, not hidden.',
    },
  ];
}
