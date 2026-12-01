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
      <h1 class="not-found__title" id="md-404-heading">That route is not docked here.</h1>
      <p class="not-found__body">
        The page you requested does not exist. The workspace is a single page — start from the hero
        input on the home page.
      </p>
      <a class="md-button md-button--accent" routerLink="/">
        <md-icon name="arrow-right" [size]="15" />
        Back to the workspace
      </a>
    </section>
  `,
  styles: `
    .not-found {
      padding-block: var(--md-space-9);
      max-width: 56ch;
    }

    .not-found__title {
      font-size: var(--md-text-2xl);
      margin-top: 0.4rem;
    }

    .not-found__body {
      margin-block: var(--md-space-4) var(--md-space-5);
      color: var(--md-muted);
      line-height: 1.65;
    }
  `,
})
export class NotFoundPage {}
