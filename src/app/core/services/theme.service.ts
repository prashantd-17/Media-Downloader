import { DOCUMENT, Injectable, inject, signal } from '@angular/core';

export type ThemeName = 'light' | 'dark';

const STORAGE_KEY = 'mediadock.theme';

/**
 * Theme state persisted to localStorage, defaulting to the operating-system preference.
 * Applied as `data-theme` on <html> so every design token swaps at once.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly theme = signal<ThemeName>(this.initialTheme());

  constructor() {
    this.apply(this.theme());
  }

  toggle(): ThemeName {
    const next: ThemeName = this.theme() === 'dark' ? 'light' : 'dark';
    this.set(next);
    return next;
  }

  set(theme: ThemeName): void {
    this.theme.set(theme);
    this.apply(theme);
    try {
      window.localStorage?.setItem(STORAGE_KEY, theme);
    } catch {
      /* storage may be unavailable; the theme still applies for this session */
    }
  }

  private initialTheme(): ThemeName {
    try {
      const stored = window.localStorage?.getItem(STORAGE_KEY);
      if (stored === 'light' || stored === 'dark') return stored;
    } catch {
      /* ignore */
    }
    const prefersDark = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
    return prefersDark ? 'dark' : 'light';
  }

  private apply(theme: ThemeName): void {
    const root = this.document.documentElement;
    root.setAttribute('data-theme', theme);
    const meta = this.document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', theme === 'dark' ? '#12110d' : '#f4f1ea');
  }
}
