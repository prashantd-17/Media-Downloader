import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './app';

describe('App shell', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<App>>;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    });
    fixture = TestBed.createComponent(App);
    fixture.detectChanges();
  });

  it('renders the page landmarks', () => {
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('md-navbar')).toBeTruthy();
    expect(element.querySelector('main#main-content')).toBeTruthy();
    expect(element.querySelector('md-footer')).toBeTruthy();
    expect(element.querySelector('md-toast-container')).toBeTruthy();
  });

  it('provides a skip link for keyboard users', () => {
    const skip: HTMLAnchorElement = fixture.nativeElement.querySelector('.md-skip-link');
    expect(skip.getAttribute('href')).toBe('#main-content');
  });

  it('reserves a polite live region for announcements', () => {
    const region = fixture.nativeElement.querySelector('#md-live-region');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('role')).toBe('status');
  });

  it('wraps routed content in an outlet', () => {
    expect(fixture.nativeElement.querySelector('router-outlet')).toBeTruthy();
  });
});
