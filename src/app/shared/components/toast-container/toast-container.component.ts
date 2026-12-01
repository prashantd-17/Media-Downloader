import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { IconComponent } from '../icon/icon.component';
import { IconName } from '../icon/icon-paths';
import { NotificationService, ToastKind } from '../../../core/services/notification.service';

const ICON_BY_KIND: Record<ToastKind, IconName> = {
  info: 'info',
  success: 'check-circle',
  warning: 'alert',
  error: 'alert',
};

@Component({
  selector: 'md-toast-container',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="toasts" aria-live="polite" aria-atomic="false" data-testid="toasts">
      @for (toast of notifications.toasts(); track toast.id) {
        <div
          class="toast"
          [attr.data-kind]="toast.kind"
          [attr.role]="toast.kind === 'error' ? 'alert' : 'status'"
        >
          <md-icon [name]="icon(toast.kind)" [size]="16" />
          <div class="toast__body">
            <p class="toast__message">{{ toast.message }}</p>
            @if (toast.detail) {
              <p class="toast__detail">{{ toast.detail }}</p>
            }
          </div>
          <button type="button" class="toast__close" (click)="notifications.dismiss(toast.id)" aria-label="Dismiss notification">
            <md-icon name="close" [size]="14" />
          </button>
        </div>
      }
    </div>
  `,
  styles: `
    .toasts {
      position: fixed;
      right: clamp(1rem, 3vw, 2rem);
      bottom: clamp(1rem, 3vw, 2rem);
      z-index: 80;
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      width: min(24rem, calc(100vw - 2rem));
      pointer-events: none;
    }

    .toast {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: start;
      gap: 0.65rem;
      padding: 0.75rem 0.85rem;
      background: var(--md-surface-raised);
      border: 1px solid var(--md-line-strong);
      border-left-width: 3px;
      border-radius: var(--md-radius-sm);
      box-shadow: var(--md-elevation-3);
      color: var(--md-ink);
      pointer-events: auto;
      animation: toast-in var(--md-duration-slow) var(--md-ease);
    }

    .toast[data-kind='success'] { border-left-color: var(--md-success); }
    .toast[data-kind='error'] { border-left-color: var(--md-danger); }
    .toast[data-kind='warning'] { border-left-color: var(--md-warning); }
    .toast[data-kind='info'] { border-left-color: var(--md-line-strong); }

    .toast__message {
      font-size: var(--md-text-sm);
      font-weight: 600;
      line-height: 1.35;
    }

    .toast__detail {
      margin-top: 0.2rem;
      font-size: var(--md-text-xs);
      color: var(--md-muted);
      line-height: 1.45;
    }

    .toast__close {
      display: grid;
      place-items: center;
      width: 1.4rem;
      height: 1.4rem;
      color: var(--md-faint);
      border-radius: var(--md-radius-xs);
    }

    .toast__close:hover { color: var(--md-ink); background: var(--md-surface-sunken); }

    @keyframes toast-in {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
  `,
})
export class ToastContainerComponent {
  readonly notifications = inject(NotificationService);

  icon(kind: ToastKind): IconName {
    return ICON_BY_KIND[kind];
  }
}
