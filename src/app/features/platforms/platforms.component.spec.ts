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

  it('derives every capability badge from the health report', () => {
    const element = detect();
    const youtube = element.querySelector('[data-testid="platform-youtube"]');
    expect(youtube?.getAttribute('data-state')).toBe('ready');
    expect(youtube?.textContent).toContain('downloads ready');
    expect(youtube?.textContent).toContain('Media details');
    expect(youtube?.textContent).toContain('Downloading');
  });

  it('reports Instagram as metadata-only with the honest reason', () => {
    platform.setHealth(healthReport({ providers: [capabilities(), instagram] }));
    const element = detect();
    const card = element.querySelector('[data-testid="platform-instagram"]');

    expect(card?.getAttribute('data-state')).toBe('metadata-only');
    expect(card?.textContent).toContain('descriptions only');
    expect(card?.textContent).toContain('Format options not available');
    expect(card?.textContent).toContain('Downloading not available');
    expect(card?.textContent).toContain('Downloads are switched off on this server');
  });

  it('does not advertise a capability the backend reports as disabled', () => {
    platform.setHealth(
      healthReport({
        providers: [
          capabilities({
            download: false,
            formatDiscovery: false,
            merge: false,
            audioOnly: false,
            limitations: ['The media engine is disabled on this deployment.'],
          }),
        ],
      }),
    );
    const element = detect();
    const card = element.querySelector('[data-testid="platform-youtube"]');

    expect(card?.getAttribute('data-state')).toBe('metadata-only');
    expect(card?.textContent).toContain('The media engine is disabled on this deployment.');
  });

  it('publishes the server limits instead of guessing them', () => {
    const element = detect();
    expect(element.textContent).toContain('512 MB per file');
    expect(element.textContent).toContain('2 concurrent jobs');
    expect(element.textContent).toContain('30 min');
  });

  it('shows a retry action when the report could not be loaded', () => {
    platform.failed.set(true);
    const element = detect();

    expect(element.textContent).toContain('The capability report could not be loaded.');
    const retry = element.querySelector('button') as HTMLButtonElement | null;
    retry?.click();
    expect(platform.loadCalls).toBe(1);
  });

  it('shows skeletons while the first load is in flight', () => {
    platform.setHealth(null);
    platform.loading.set(true);
    const element = detect();
    expect(element.querySelectorAll('.card--skeleton').length).toBe(2);
  });
});
