import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from '../../shared/components/icon/icon.component';

@Component({
  selector: 'md-not-found-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent],
  template: `
    <section class="not-found md-page" aria-labelledby="md-404-heading">
      <p class="md-eyebrow">Error 404</p>
      <h1 class="not-found__title" id="md-404-heading">This page isn’t here</h1>
      <p class="not-found__body">
        The link may be out of date. Everything MediaDock does starts on the home page — paste a video
        link there and you are one step away.
      </p>
      <a class="md-btn md-btn--primary" routerLink="/">
        <md-icon name="arrow-right" [size]="16" />
        Back to MediaDock
      </a>
    </section>
  `,
  styles: `
    .not-found {
      display: grid;
      justify-items: start;
      gap: 0.75rem;
      padding-block: var(--md-space-8);
      max-width: 52ch;
    }

    .not-found__title {
      font-size: var(--md-text-2xl);
    }

    .not-found__body {
      margin-bottom: var(--md-space-3);
      color: var(--md-muted);
      line-height: 1.7;
    }
  `,
})
export class NotFoundPage {}
