import { Injectable, signal } from '@angular/core';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  detail?: string;
  /** Milliseconds before auto-dismiss; 0 keeps the toast until dismissed. */
  durationMs: number;
}

/** Small, dependency-free toast queue with explicit dismissal (no timers leaking past the view). */
@Injectable({ providedIn: 'root' })
export class NotificationService {
  private counter = 0;
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  readonly toasts = signal<Toast[]>([]);

  show(message: string, kind: ToastKind = 'info', options: { detail?: string; durationMs?: number } = {}): number {
    const id = ++this.counter;
    const toast: Toast = {
      id,
      kind,
      message,
      detail: options.detail,
      durationMs: options.durationMs ?? (kind === 'error' ? 9000 : 5000),
    };
    this.toasts.update((current) => [...current.slice(-3), toast]);
    if (toast.durationMs > 0) {
      const timer = setTimeout(() => this.dismiss(id), toast.durationMs);
      this.timers.set(id, timer);
    }
    return id;
  }

  success(message: string, detail?: string): number {
    return this.show(message, 'success', { detail });
  }

  error(message: string, detail?: string): number {
    return this.show(message, 'error', { detail });
  }

  warning(message: string, detail?: string): number {
    return this.show(message, 'warning', { detail });
  }

  info(message: string, detail?: string): number {
    return this.show(message, 'info', { detail });
  }

  dismiss(id: number): void {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    this.toasts.update((current) => current.filter((toast) => toast.id !== id));
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.toasts.set([]);
  }
}
