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

  it('defaults to light when the OS has no dark preference', () => {
    const original = window.matchMedia;
    (window as unknown as { matchMedia: undefined }).matchMedia = undefined;

    try {
      const service = TestBed.inject(ThemeService);
      expect(service.theme()).toBe('light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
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
    const next = service.toggle();
    expect(next).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('mediadock.theme')).toBe('dark');

    expect(service.toggle()).toBe('light');
    expect(localStorage.getItem('mediadock.theme')).toBe('light');
  });

  it('ignores an unknown stored value', () => {
    localStorage.setItem('mediadock.theme', 'sepia');
    const service = TestBed.inject(ThemeService);
    expect(['light', 'dark']).toContain(service.theme());
  });
});
