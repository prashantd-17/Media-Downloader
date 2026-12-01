import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NavbarComponent } from './navbar.component';

describe('NavbarComponent', () => {
  let fixture: ComponentFixture<NavbarComponent>;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    const liveRegion = document.createElement('div');
    liveRegion.id = 'md-live-region';
    document.body.appendChild(liveRegion);

    TestBed.configureTestingModule({
      imports: [NavbarComponent],
      providers: [provideRouter([])],
    });
    fixture = TestBed.createComponent(NavbarComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.getElementById('md-live-region')?.remove();
    TestBed.resetTestingModule();
  });

  it('links to the in-page sections', () => {
    const links = Array.from(fixture.nativeElement.querySelectorAll('.navbar__links a')) as HTMLAnchorElement[];
    expect(links.map((link) => link.textContent?.trim())).toEqual(['Platforms', 'How it works', 'FAQ']);
    expect(links[0].getAttribute('href')).toContain('platforms');
    expect(links[2].getAttribute('href')).toContain('faq');
  });

  it('toggles the theme and announces the change', () => {
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="theme-toggle"]');
    const before = document.documentElement.getAttribute('data-theme');

    button.click();
    fixture.detectChanges();

    expect(document.documentElement.getAttribute('data-theme')).not.toBe(before);
    expect(document.getElementById('md-live-region')?.textContent).toMatch(/theme enabled/);
    expect(button.getAttribute('aria-pressed')).toBe(String(fixture.componentInstance.theme() === 'dark'));
  });

  it('opens and closes the mobile menu', () => {
    const toggle: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="menu-toggle"]');
    expect(fixture.nativeElement.querySelector('#md-mobile-nav')).toBeNull();

    toggle.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#md-mobile-nav')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#md-mobile-nav')).toBeNull();
  });

  it('closes the mobile menu on Escape', () => {
    fixture.componentInstance.toggleMenu();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#md-mobile-nav')).toBeTruthy();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('#md-mobile-nav')).toBeNull();
  });
});
