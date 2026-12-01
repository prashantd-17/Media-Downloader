# MediaDock interface

One page does the work: **paste → preview → choose a format → download**. Everything else on the
page supports that path. Nothing in the customer-facing interface names a codec, a stream id, an
engine, a filesystem path, an error code or a job token.

## The journey

| Step | Screen | What the person sees |
| --- | --- | --- |
| 1 | Hero | One headline, one link field, one primary button, three honest promises. |
| 2 | Checking | A skeleton shaped like the result, with a polite live announcement. |
| 3 | Preview | Thumbnail, title, creator, length, platform, and a "Change link" escape hatch. |
| 4 | Formats | Two tabs (Video / Audio) and one card per option the **server** reported. |
| 5 | Progress | Six named steps, live percentage, bytes received, cancel. |
| 6 | Ready | Verified file name, size, length, `Download file`, `Download another`. |

Failures interrupt any step with a titled card, a plain sentence, a next action, and — collapsed
under "Support details" — a reference code for the operator. The code never appears in the sentence.

## Design tokens

All tokens live in `src/styles.scss`; no component hard-codes a colour, radius or shadow.

| Group | Tokens |
| --- | --- |
| Ground | `--md-bg`, `--md-bg-soft`, `--md-surface`, `--md-surface-raised`, `--md-surface-sunken`, `--md-surface-hover` |
| Ink | `--md-ink`, `--md-ink-soft`, `--md-muted`, `--md-faint` |
| Lines | `--md-line`, `--md-line-strong`, `--md-line-accent` |
| Accent | `--md-accent` (mint), `--md-accent-strong`, `--md-accent-press`, `--md-accent-soft`, `--md-accent-ink` |
| Status | `--md-success`, `--md-warning`, `--md-danger`, `--md-info` (+ `-soft` pairs) |
| Type | `--md-font-sans`, `--md-font-mono`, `--md-text-2xs … --md-text-3xl`, leading and tracking |
| Space | `--md-space-1 … --md-space-10` (4 px base) |
| Radius | `--md-radius-xs … --md-radius-xl`, `--md-radius-pill` |
| Elevation | `--md-shadow-1 … --md-shadow-3`, `--md-ring` |
| Motion | `--md-ease`, `--md-ease-out`, `--md-duration-fast/base/slow` |

Dark is the default identity; `:root[data-theme='light']` re-maps the same token names, so no
component knows which theme is active. The stored choice is applied before first paint by a small
inline script in `index.html`, which is why the app never flashes the wrong ground.

## Type

Inter, self-hosted as a 48 kB variable font (`public/fonts/inter-latin-wght.woff2`, latin subset,
weights 100–900). No request to a font CDN, so the interface renders identically offline and inside a
container.

## Primitives (global, in `styles.scss`)

`.md-page` · `.md-section` · `.md-eyebrow` · `.md-btn` (+ `--primary`, `--secondary`, `--quiet`,
`--danger`, `--lg`, `--block`) · `.md-icon-btn` · `.md-card` · `.md-chip` (+ tone modifiers) ·
`.md-skeleton` · `.md-spin` · `.md-sr-only` · `.md-skip-link`

## Components

| Component | Responsibility |
| --- | --- |
| `md-brand` | Mark + wordmark, one size scale. |
| `md-navbar` | Sticky header: brand, three destinations, theme switch, mobile sheet. |
| `md-media-inspector` | The link field: validation, clipboard paste, instant platform recognition. Emits the URL; owns no transport. |
| `md-media-preview` | What the link is. Falls back to a placeholder when the source publishes no thumbnail. |
| `md-format-selector` | Real options only. Radio-group semantics, arrow-key navigation, one primary CTA named after the choice. |
| `md-stage-track` | Six steps derived from the server's stages, plus a screen-reader announcement. |
| `md-progress-bar` | Server percentage, or an honest indeterminate state before the first measurement. |
| `md-download-manager` | Progress, verified result, failure, cancellation. |
| `md-platforms` | The two supported platforms, worded by what the backend can actually do. |
| `md-faq` | Native `<details>` accordion — no JavaScript behaviour to break. |
| `md-footer` | Brand, product and legal links, authorised-use reminder. |
| `md-toast-container` | Transient confirmations; `aria-live="polite"`. |

## Rules this interface keeps

1. **No invented numbers.** Percentages, sizes and durations come from the API or are omitted.
2. **No invented options.** The format list is the server's list; options the server cannot handle
   stay visible with the reason attached.
3. **No completion before verification.** The success screen only renders for `completed` jobs, and
   `Download file` is bound to the protected endpoint behind the job token.
4. **No jargon in the customer path.** Words like mux, probe, codec, yt-dlp, FFmpeg, `yt:…` and
   machine error codes do not appear on screen. They remain in logs and in the API.
5. **Motion is optional.** Every animation is disabled under `prefers-reduced-motion`.
6. **Mobile is designed, not shrunk.** The field stacks into input + paste + full-width primary by
   640 px; the workbench collapses to one column at 900 px; the stepper and success actions stack.

## Verifying it

```bash
npm test        # 157 Vitest specs: components, services, formatting, error copy
npm run build   # production build, checked against the 400 kB initial budget
```

The specs assert behaviour rather than pixels: what a person can click, what they read when
something fails, and what the interface refuses to show.
