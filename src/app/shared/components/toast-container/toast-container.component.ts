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
        <div class="toast" [attr.data-kind]="toast.kind" [attr.role]="toast.kind === 'error' ? 'alert' : 'status'">
          <md-icon class="toast__icon" [name]="icon(toast.kind)" [size]="16" />
          <div class="toast__body">
            <p class="toast__message">{{ toast.message }}</p>
            @if (toast.detail) {
              <p class="toast__detail">{{ toast.detail }}</p>
            }
          </div>
          <button
            type="button"
            class="toast__close"
            (click)="notifications.dismiss(toast.id)"
            aria-label="Dismiss notification"
          >
            <md-icon name="close" [size]="13" />
          </button>
        </div>
      }
    </div>
  `,
  styles: `
    .toasts {
      position: fixed;
      right: clamp(0.75rem, 3vw, 1.75rem);
      bottom: clamp(0.75rem, 3vw, 1.75rem);
      z-index: 90;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      width: min(23rem, calc(100vw - 1.5rem));
      pointer-events: none;
    }

    .toast {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: start;
      gap: 0.6rem;
      padding: 0.75rem 0.8rem;
      background: var(--md-surface-raised);
      border: 1px solid var(--md-line-strong);
      border-radius: var(--md-radius-md);
      box-shadow: var(--md-shadow-3);
      color: var(--md-ink);
      pointer-events: auto;
      animation: toast-in var(--md-duration) var(--md-ease-out);
    }

    .toast__icon {
      margin-top: 0.1rem;
    }

    .toast[data-kind='success'] .toast__icon {
      color: var(--md-success);
    }
    .toast[data-kind='error'] .toast__icon {
      color: var(--md-danger);
    }
    .toast[data-kind='warning'] .toast__icon {
      color: var(--md-warning);
    }
    .toast[data-kind='info'] .toast__icon {
      color: var(--md-info);
    }

    .toast__message {
      font-size: var(--md-text-sm);
      font-weight: 600;
      line-height: 1.4;
    }

    .toast__detail {
      margin-top: 0.15rem;
      color: var(--md-muted);
      font-size: var(--md-text-xs);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .toast__close {
      display: grid;
      place-items: center;
      width: 1.5rem;
      height: 1.5rem;
      border-radius: var(--md-radius-xs);
      color: var(--md-faint);
      transition: color var(--md-duration) var(--md-ease), background-color var(--md-duration) var(--md-ease);
    }

    .toast__close:hover {
      color: var(--md-ink);
      background: var(--md-surface-hover);
    }

    @keyframes toast-in {
      from {
        opacity: 0;
        transform: translateY(8px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }
  `,
})
export class ToastContainerComponent {
  readonly notifications = inject(NotificationService);

  icon(kind: ToastKind): IconName {
    return ICON_BY_KIND[kind];
  }
}
