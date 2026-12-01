import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { MediaPreviewComponent } from './media-preview.component';
import { inspection } from '../../testing/fixtures';

describe('MediaPreviewComponent', () => {
  let fixture: ComponentFixture<MediaPreviewComponent>;

  function create(overrides: Parameters<typeof inspection>[0] = {}): HTMLElement {
    TestBed.configureTestingModule({ imports: [MediaPreviewComponent] });
    fixture = TestBed.createComponent(MediaPreviewComponent);
    fixture.componentRef.setInput('inspection', inspection(overrides));
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('shows the things a person needs to recognise the video', () => {
    const element = create();
    expect(element.querySelector('[data-testid="preview-title"]')?.textContent).toContain('Example media title');
    expect(element.textContent).toContain('Example channel');
    expect(element.textContent).toContain('6:12');
    expect(element.textContent).toContain('YouTube');
    expect(element.textContent).toContain('Video');
  });

  it('never exposes internal identifiers or codecs', () => {
    const element = create();
    expect(element.textContent).not.toContain('yt:137+140');
    expect(element.textContent).not.toContain('h264');
    expect(element.textContent).not.toContain('aac');
  });

  it('renders the thumbnail with a no-referrer policy', () => {
    const element = create();
    const image = element.querySelector('.preview__media img') as HTMLImageElement | null;
    expect(image).toBeTruthy();
    expect(image?.getAttribute('src')).toContain('i.ytimg.com');
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image?.getAttribute('alt')).toContain('Example media title');
  });

  it('falls back to a placeholder when no thumbnail exists', () => {
    const element = create({ thumbnail: null });
    expect(element.querySelector('.preview__media img')).toBeNull();
    expect(element.textContent).toContain('No preview available');
  });

  it('falls back to the placeholder when the thumbnail fails to load', () => {
    const element = create();
    const image = element.querySelector('.preview__media img') as HTMLImageElement;
    image.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    expect(element.querySelector('.preview__media img')).toBeNull();
    expect(element.textContent).toContain('No preview available');
  });

  it('states plainly when an item cannot be downloaded', () => {
    const element = create({
      downloadable: false,
      formats: [],
      audioOptions: [],
      limitations: ['Instagram does not expose downloadable streams.'],
      capabilities: { ...inspection().capabilities, canCreateJob: false, download: false, formatDiscovery: false },
    });
    expect(element.querySelector('[data-testid="not-downloadable"]')?.textContent).toContain(
      'does not expose downloadable streams',
    );
  });

  it('uses a portrait layout for Instagram items', () => {
    const element = create({
      platform: 'instagram',
      platformLabel: 'Instagram',
      kind: 'video',
    });
    expect(element.querySelector('.preview__media')?.getAttribute('data-layout')).toBe('portrait');
    expect(element.textContent).toContain('Instagram');
  });

  it('shows an untitled placeholder rather than an empty heading', () => {
    const element = create({ title: null });
    expect(element.querySelector('[data-testid="preview-title"]')?.textContent).toContain('Untitled video');
  });

  it('hides the duration badge when the source does not report one', () => {
    const element = create({ duration: null });
    expect(element.querySelector('.preview__duration')).toBeNull();
  });
});
