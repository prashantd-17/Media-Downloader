import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from '../../shared/components/icon/icon.component';

type LegalKind = 'privacy' | 'terms';

interface LegalSection {
  heading: string;
  body: string;
}

interface LegalDocument {
  title: string;
  lede: string;
  updated: string;
  sections: LegalSection[];
}

/**
 * The two legal pages, written in the same plain language as the rest of the product.
 * They describe what this deployment actually does — no boilerplate promises.
 */
const DOCUMENTS: Record<LegalKind, LegalDocument> = {
  privacy: {
    title: 'Privacy',
    lede: 'What MediaDock handles when you paste a link, and what it deliberately does not keep.',
    updated: 'Last updated November 2026',
    sections: [
      {
        heading: 'No account, no profile',
        body: 'You do not create an account and we do not build a profile of you. There is nothing to sign in to and no advertising tracker on these pages.',
      },
      {
        heading: 'What happens to your link',
        body: 'When you paste a link, it is sent to this server so the video details and available formats can be read from the platform. The link is used to prepare your file and is not published anywhere.',
      },
      {
        heading: 'Your files',
        body: 'Finished files are written to a temporary directory on the server, addressed by a job reference that only your browser holds. They are deleted when the download window expires, when a job fails or is cancelled, and by a periodic cleanup.',
      },
      {
        heading: 'What is logged',
        body: 'The server logs request identifiers, timings, status codes, and error categories so problems can be diagnosed. Logs never contain the content of your downloads. Delivery of the file itself happens over the same origin you are using now.',
      },
      {
        heading: 'Third parties',
        body: 'YouTube and Instagram process requests according to their own privacy policies. MediaDock does not sign in to those platforms, does not use your cookies for them, and cannot reach private content.',
      },
      {
        heading: 'On your device',
        body: 'Your theme preference is stored in your browser. Nothing else is kept locally except a short-lived reference to an unfinished download, which is cleared when the job finishes or the browser session ends.',
      },
    ],
  },
  terms: {
    title: 'Terms',
    lede: 'The short version of the deal: use MediaDock for content you have the right to save.',
    updated: 'Last updated November 2026',
    sections: [
      {
        heading: 'Use it responsibly',
        body: 'Only download media you own, that is licensed for reuse, or that the platform permits you to save. You are responsible for how you use what you download and for following copyright law where you live.',
      },
      {
        heading: 'What MediaDock will not do',
        body: 'MediaDock does not bypass DRM, paywalls, private-content controls, age gates or authentication. When content is protected, the app reports that instead of working around it.',
      },
      {
        heading: 'Availability',
        body: 'The service is provided as-is, for personal use. Platforms change their systems often, so a link that works today may not work tomorrow, and jobs can fail for reasons outside our control.',
      },
      {
        heading: 'Limits',
        body: 'Files above the server’s size limit are refused, downloads run one at a time, request rates are limited, and prepared files expire automatically. These limits keep the service usable for everyone.',
      },
      {
        heading: 'No affiliation',
        body: 'MediaDock is an independent tool. It is not affiliated with, endorsed by, or sponsored by YouTube, Instagram, or their parent companies. All trademarks belong to their owners.',
      },
      {
        heading: 'Changes',
        body: 'These terms may be updated as the product changes. The date at the top of this page always reflects the current version.',
      },
    ],
  },
};

@Component({
  selector: 'md-legal-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent],
  template: `
    <article class="legal md-page" aria-labelledby="md-legal-heading">
      <a class="legal__back" routerLink="/">
        <md-icon name="arrow-right" [size]="14" />
        Back to MediaDock
      </a>

      <header class="legal__head">
        <p class="md-eyebrow">{{ document().updated }}</p>
        <h1 class="legal__title" id="md-legal-heading">{{ document().title }}</h1>
        <p class="legal__lede">{{ document().lede }}</p>
      </header>

      <div class="legal__sections">
        @for (section of document().sections; track section.heading) {
          <section class="legal__section">
            <h2>{{ section.heading }}</h2>
            <p>{{ section.body }}</p>
          </section>
        }
      </div>

      <p class="legal__note">
        This page is a plain-language summary of how MediaDock behaves. It is not legal advice.
      </p>
    </article>
  `,
  styles: `
    .legal {
      padding-block: var(--md-space-7) var(--md-space-8);
      max-width: 68ch;
    }

    .legal__back {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      color: var(--md-muted);
      font-size: var(--md-text-sm);
      transition: color var(--md-duration) var(--md-ease);
    }

    .legal__back md-icon {
      transform: rotate(180deg);
    }

    .legal__back:hover {
      color: var(--md-ink);
    }

    .legal__head {
      display: grid;
      gap: 0.6rem;
      margin-block: var(--md-space-5) var(--md-space-6);
    }

    .legal__title {
      font-size: var(--md-text-2xl);
    }

    .legal__lede {
      color: var(--md-muted);
      font-size: var(--md-text-md);
      line-height: 1.6;
    }

    .legal__sections {
      display: grid;
      gap: var(--md-space-5);
    }

    .legal__section h2 {
      margin-bottom: 0.35rem;
      font-size: var(--md-text-md);
    }

    .legal__section p {
      color: var(--md-muted);
      line-height: 1.7;
    }

    .legal__note {
      margin-top: var(--md-space-6);
      padding-top: var(--md-space-4);
      border-top: 1px solid var(--md-line);
      color: var(--md-faint);
      font-size: var(--md-text-xs);
    }
  `,
})
export class LegalPage {
  /** Bound from the route's `data.kind` by `withComponentInputBinding()`. */
  readonly kind = input<LegalKind>('privacy');

  readonly document = computed(() => DOCUMENTS[this.kind()] ?? DOCUMENTS.privacy);
}
