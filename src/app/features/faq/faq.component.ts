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
        'No, and neither should you. MediaDock lists only the streams the source actually returned at inspection time. If a video has no 4K stream, no 4K row appears. If the stream list cannot be resolved at all, the panel says that instead of inventing a ladder.',
    },
    {
      question: 'Why does audio sometimes say "muxed"?',
      answer:
        'Many high-resolution video streams are published without an audio track. FFmpeg combines the video stream with a separate audio stream on the server, using stream copy so nothing is re-encoded and lip-sync is preserved. The completed file is then verified with FFprobe before you can download it.',
    },
    {
      question: 'Why is Instagram downloading not available?',
      answer:
        'Instagram does not publish an authorized API that returns downloadable media streams. Metadata can be read through the official oEmbed API when a token is configured, but MediaDock will not scrape pages or call private endpoints to obtain a file. That is a product limit, stated on purpose.',
    },
    {
      question: 'What happens to my files?',
      answer:
        'Processing happens in a private temporary directory that only your job can address. Files are deleted when the download window expires, when a job fails or is cancelled, and the server sweeps orphaned directories on a timer. Nothing is kept permanently.',
    },
    {
      question: 'Does progress reflect real work?',
      answer:
        'Yes. The percentage comes from bytes actually written during transfer and from FFmpeg’s own timestamp output while processing. If a value cannot be measured, the indicator stays indeterminate rather than pretending to advance.',
    },
    {
      question: 'Can this run on a free hosting tier?',
      answer:
        'It can run, but a free instance sleeps, restarts and has ephemeral storage. A restarted worker cannot resume an interrupted job — the job is reported as failed, never as completed. For large files or many concurrent jobs, a paid instance with persistent storage is required; that dependency is documented, not hidden.',
    },
  ];
}
