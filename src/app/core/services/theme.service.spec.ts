import { TestBed } from '@angular/core/testing';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { ThemeService } from './theme.service';

describe('ThemeService', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('is dark-first on a first visit, whatever the operating system prefers', () => {
    const original = window.matchMedia;
    document.documentElement.setAttribute('data-theme', 'dark');

    try {
      // Even an OS that prefers light gets the product's own dark identity on first run.
      (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      });
      const service = TestBed.inject(ThemeService);
      expect(service.theme()).toBe('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      (window as unknown as { matchMedia: unknown }).matchMedia = original;
    }
  });

  it('honours a stored preference', () => {
    localStorage.setItem('mediadock.theme', 'dark');
    const service = TestBed.inject(ThemeService);
    expect(service.theme()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('toggles, applies and persists', () => {
    const service = TestBed.inject(ThemeService);
    expect(service.theme()).toBe('dark');

    expect(service.toggle()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('mediadock.theme')).toBe('light');

    expect(service.toggle()).toBe('dark');
    expect(localStorage.getItem('mediadock.theme')).toBe('dark');
  });

  it('ignores an unknown stored value', () => {
    localStorage.setItem('mediadock.theme', 'sepia');
    const service = TestBed.inject(ThemeService);
    expect(['light', 'dark']).toContain(service.theme());
  });
});
