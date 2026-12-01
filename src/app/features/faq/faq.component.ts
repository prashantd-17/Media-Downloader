import { ChangeDetectionStrategy, Component } from '@angular/core';

interface FaqEntry {
  question: string;
  answer: string;
}

/**
 * Short, honest answers. Nothing here promises a capability the backend does not have, and the
 * native <details>/<summary> element gives keyboard and screen-reader behaviour for free.
 */
@Component({
  selector: 'md-faq',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="faq md-section" id="faq" aria-labelledby="md-faq-heading">
      <div class="md-page faq__inner">
        <header class="md-section__head faq__head">
          <p class="md-eyebrow">Questions</p>
          <h2 class="md-section__title" id="md-faq-heading">Good to know</h2>
          <p class="md-section__lede">
            Straight answers about what MediaDock does, what it never does, and where your files go.
          </p>
        </header>

        <div class="faq__list">
          @for (entry of entries; track entry.question; let index = $index) {
            <details class="faq__item" [attr.open]="index === 0 ? '' : null">
              <summary class="faq__summary">
                <span class="faq__question">{{ entry.question }}</span>
                <span class="faq__chevron" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6">
                    <path d="M4 6.5 8 10.5l4-4" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </summary>
              <p class="faq__answer">{{ entry.answer }}</p>
            </details>
          }
        </div>

        <p class="faq__reminder">
          <span aria-hidden="true">©</span>
          Only download videos you own, that are licensed for reuse, or that the platform allows you to
          save. MediaDock is not affiliated with, endorsed by, or sponsored by YouTube or Instagram.
        </p>
      </div>
    </section>
  `,
  styles: `
    .faq {
      border-top: 1px solid var(--md-line);
    }

    .faq__inner {
      display: grid;
      gap: var(--md-space-5);
    }

    .faq__inner .md-section__head {
      margin-bottom: 0;
    }

    .faq__list {
      display: grid;
      gap: 0.5rem;
      max-width: 62rem;
    }

    .faq__item {
      border: 1px solid var(--md-line);
      border-radius: var(--md-radius-md);
      background: var(--md-surface);
      transition: border-color var(--md-duration) var(--md-ease), background-color var(--md-duration) var(--md-ease);
    }

    .faq__item:hover {
      border-color: var(--md-line-strong);
    }

    .faq__item[open] {
      background: var(--md-surface-raised);
      border-color: var(--md-line-strong);
    }

    .faq__summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--md-space-4);
      padding: 1rem 1.15rem;
      cursor: pointer;
      list-style: none;
      color: var(--md-ink);
      font-size: var(--md-text-base);
      font-weight: 500;
    }

    .faq__summary::-webkit-details-marker {
      display: none;
    }

    .faq__summary:focus-visible {
      outline: none;
      box-shadow: var(--md-focus-ring);
      border-radius: var(--md-radius-md);
    }

    .faq__chevron {
      display: grid;
      place-items: center;
      color: var(--md-faint);
      transition: transform var(--md-duration) var(--md-ease), color var(--md-duration) var(--md-ease);
    }

    .faq__item[open] .faq__chevron {
      transform: rotate(180deg);
      color: var(--md-accent);
    }

    .faq__answer {
      padding: 0 1.15rem 1.15rem;
      max-width: 72ch;
      color: var(--md-muted);
      font-size: var(--md-text-sm);
      line-height: 1.68;
    }

    .faq__reminder {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      max-width: 78ch;
      color: var(--md-faint);
      font-size: var(--md-text-xs);
      line-height: 1.6;
    }
  `,
})
export class FaqComponent {
  readonly entries: FaqEntry[] = [
    {
      question: 'How do I download a video?',
      answer:
        'Copy a YouTube or Instagram link, paste it into the box at the top of the page, and press Download. We show you the video and the qualities it is available in, you pick one, and the finished file appears in your browser’s downloads.',
    },
    {
      question: 'Which platforms are supported?',
      answer:
        'YouTube and Instagram. Other platforms are not supported and will not appear here, so there is no button that leads nowhere. On Instagram only public posts and reels can be processed — private accounts are never accessed.',
    },
    {
      question: 'Which qualities can I choose?',
      answer:
        'Exactly the ones the video offers: usually a few video resolutions from 360p up to 1080p or higher, plus audio-only options. If a video has no 4K version, you will not see one. The size next to each option comes from the video itself.',
    },
    {
      question: 'Can I download audio only?',
      answer:
        'Yes, when the source publishes an audio track. Pick the Audio tab to see the audio formats available for that video and save one file without the picture.',
    },
    {
      question: 'Why is a quality greyed out?',
      answer:
        'Some options are bigger than this server is allowed to handle. They stay visible with the reason written next to them instead of quietly disappearing, so you always know why a choice is missing.',
    },
    {
      question: 'Why did my download fail?',
      answer:
        'The most common reasons are a private or removed video, a region restriction, or a stream that changed while the file was being prepared. We delete anything half-finished and tell you what happened — you can always try again or pick a lower quality.',
    },
    {
      question: 'Do I need to install anything?',
      answer:
        'No. MediaDock runs in your browser on phones, tablets and computers. There is nothing to install and no account to create.',
    },
    {
      question: 'Where do my files go?',
      answer:
        'Straight to your device, wherever your browser saves downloads — usually the Downloads folder. Files are prepared on the server temporarily and removed automatically, so nothing is kept permanently.',
    },
    {
      question: 'Is MediaDock affiliated with YouTube or Instagram?',
      answer:
        'No. MediaDock is an independent tool and is not affiliated with, endorsed by, or sponsored by either platform. Only download content you own or have permission to save, and follow the platform’s terms and the law where you live.',
    },
  ];
}
