import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The MediaDock mark and wordmark.
 *
 * The glyph is a download arrow settled into a dock: the accent stroke is the one place the brand
 * colour appears without text next to it.
 */
@Component({
  selector: 'md-brand',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="brand" [attr.data-size]="size()">
      <span class="brand__mark" aria-hidden="true">
        <svg viewBox="0 0 64 64" width="100%" height="100%" fill="none">
          <path d="M32 15v21" stroke="currentColor" stroke-width="6" stroke-linecap="round" />
          <path
            d="M21 29l11 11 11-11"
            stroke="currentColor"
            stroke-width="6"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <path d="M18 46h28" stroke="var(--md-ink)" stroke-width="6" stroke-linecap="round" />
        </svg>
      </span>
      @if (showWordmark()) {
        <span class="brand__word">MediaDock</span>
      }
    </span>
  `,
  styles: `
    :host {
      display: inline-flex;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.6rem;
      color: var(--md-accent);
    }

    .brand__mark {
      display: grid;
      place-items: center;
      width: 2rem;
      height: 2rem;
      padding: 0.22rem;
      border-radius: 0.6rem;
      background: var(--md-surface-raised);
      border: 1px solid var(--md-line);
      color: var(--md-accent);
      box-shadow: var(--md-shadow-1);
    }

    .brand__word {
      font-size: 1rem;
      font-weight: 600;
      letter-spacing: -0.02em;
      color: var(--md-ink);
    }

    .brand[data-size='lg'] .brand__mark {
      width: 2.5rem;
      height: 2.5rem;
      border-radius: 0.75rem;
    }

    .brand[data-size='lg'] .brand__word {
      font-size: 1.15rem;
    }
  `,
})
export class BrandComponent {
  readonly size = input<'sm' | 'lg'>('sm');
  readonly showWordmark = input(true);
}
