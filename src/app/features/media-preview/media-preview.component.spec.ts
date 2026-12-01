import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { MediaPreviewComponent } from './media-preview.component';
import { audioFormat, inspection, mediaFormat } from '../../testing/fixtures';

describe('MediaPreviewComponent', () => {
  let fixture: ComponentFixture<MediaPreviewComponent>;

  function render(overrides = {}): HTMLElement {
    TestBed.configureTestingModule({ imports: [MediaPreviewComponent] });
    fixture = TestBed.createComponent(MediaPreviewComponent);
    fixture.componentRef.setInput('inspection', inspection(overrides));
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
  });

  it('shows only metadata the server returned', () => {
    const element = render();
    expect(element.querySelector('[data-testid="preview-title"]')?.textContent).toContain('Example media title');
    expect(element.textContent).toContain('Example channel');
    expect(element.textContent).toContain('6:12');
    expect(element.textContent).toContain('2');
  });

  it('renders the thumbnail with a no-referrer policy', () => {
    const element = render();
    const image = element.querySelector('.preview__media img') as HTMLImageElement;
    expect(image.getAttribute('src')).toContain('i.ytimg.com');
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.getAttribute('alt')).toContain('Example media title');
  });

  it('falls back to a placeholder when no thumbnail exists', () => {
    const element = render({ thumbnail: null });
    expect(element.querySelector('.preview__media img')).toBeNull();
    expect(element.textContent).toContain('No preview image published by the source');
  });

  it('falls back to the placeholder when the thumbnail fails to load', () => {
    const element = render();
    element.querySelector('.preview__media img')?.dispatchEvent(new Event('error'));
    fixture.detectChanges();

    expect(element.querySelector('.preview__media img')).toBeNull();
    expect(element.textContent).toContain('No preview image published by the source');
  });

  it('collapses capability notes behind a toggle', () => {
    const element = render({ limitations: ['Requires the media engine.', 'DRM content is never accessed.'] });
    expect(element.querySelector('[data-testid="limitations-list"]')).toBeNull();

    (element.querySelector('[data-testid="limitations-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const list = element.querySelector('[data-testid="limitations-list"]');
    expect(list?.textContent).toContain('Requires the media engine.');
    expect(list?.textContent).toContain('DRM content is never accessed.');
  });

  it('states that an unprocessable item will not be faked', () => {
    const element = render({
      downloadable: false,
      capabilities: { ...inspection().capabilities, canCreateJob: false, download: false },
    });
    expect(element.querySelector('[data-testid="not-downloadable"]')?.textContent).toContain(
      'MediaDock will not fabricate one.',
    );
  });

  it('never invents a size when no format reported one', () => {
    const element = render({
      formats: [mediaFormat({ fileSizeBytes: null })],
      audioOptions: [audioFormat({ fileSizeBytes: null })],
    });
    expect(element.textContent).toContain('unknown');
  });

  it('uses a portrait layout for Instagram items', () => {
    const element = render({ platform: 'instagram', platformLabel: 'Instagram' });
    expect(element.querySelector('.preview__media')?.getAttribute('data-layout')).toBe('portrait');
    expect(element.textContent).toContain('Instagram');
  });

  it('warns when metadata was only partially available', () => {
    const element = render({ metadataError: { code: 'METADATA_UNAVAILABLE', message: 'oEmbed failed' } });
    expect(element.textContent).toContain('Metadata was partially unavailable (METADATA_UNAVAILABLE)');
  });

  it('shows an untitled placeholder rather than an empty heading', () => {
    const element = render({ title: null, author: null });
    expect(element.querySelector('[data-testid="preview-title"]')?.textContent).toContain('Untitled media');
  });
});
