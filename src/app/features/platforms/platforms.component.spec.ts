import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlatformsComponent } from './platforms.component';
import { PlatformService } from '../../core/services/platform.service';
import { PlatformServiceStub } from '../../testing/test-doubles';
import { capabilities, healthReport } from '../../testing/fixtures';

const instagram = capabilities({
  platform: 'instagram',
  displayName: 'Instagram',
  metadataSource: 'instagram-oembed',
  formatDiscovery: false,
  download: false,
  audioOnly: false,
  merge: false,
  limitations: ['Downloads are switched off on this server, so Instagram posts are described only.'],
});

describe('PlatformsComponent', () => {
  let fixture: ComponentFixture<PlatformsComponent>;
  let platform: PlatformServiceStub;

  beforeEach(() => {
    platform = new PlatformServiceStub();
    TestBed.configureTestingModule({
      imports: [PlatformsComponent],
      providers: [{ provide: PlatformService, useValue: platform }],
    });
    fixture = TestBed.createComponent(PlatformsComponent);
  });

  function detect(): HTMLElement {
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  it('describes a platform by what it can actually do', () => {
    const element = detect();
    const youtube = element.querySelector('[data-testid="platform-youtube"]');

    expect(youtube?.getAttribute('data-state')).toBe('ready');
    expect(youtube?.textContent).toContain('Downloads on');
    expect(youtube?.textContent).toContain('Video with sound');
    expect(youtube?.textContent).toContain('Audio only');
  });

  it('says a platform is read-only instead of pretending it can download', () => {
    platform.setHealth(healthReport({ providers: [capabilities(), instagram] }));
    const element = detect();
    const card = element.querySelector('[data-testid="platform-instagram"]');

    expect(card?.getAttribute('data-state')).toBe('limited');
    expect(card?.textContent).toContain('Viewing only');
    expect(card?.textContent).toContain('Downloads are switched off on this server');
  });

  it('never advertises a capability the backend reports as disabled', () => {
    platform.setHealth(
      healthReport({
        providers: [
          capabilities({ download: false, formatDiscovery: false, merge: false, audioOnly: false }),
        ],
      }),
    );
    const element = detect();
    const card = element.querySelector('[data-testid="platform-youtube"]');

    expect(card?.getAttribute('data-state')).toBe('limited');
    expect(card?.textContent).toContain('Viewing only');
    // No download chips and no invented "Video with sound" promise.
    expect(card?.textContent).not.toContain('Video with sound');
  });

  it('only lists the two platforms the product supports', () => {
    const element = detect();
    const cards = element.querySelectorAll('[data-testid^="platform-"]');
    expect(cards.length).toBe(2);
  });

  it('shows a retry action when the report could not be loaded', () => {
    platform.failed.set(true);
    const element = detect();

    expect(element.textContent).toContain('couldn’t check which platforms are available');
    const retry = element.querySelector('button') as HTMLButtonElement | null;
    retry?.click();
    expect(platform.loadCalls).toBe(1);
  });

  it('shows skeletons while the first load is in flight', () => {
    platform.setHealth(null);
    platform.loading.set(true);
    const element = detect();
    expect(element.querySelectorAll('.platform-card--skeleton').length).toBe(2);
  });
});
