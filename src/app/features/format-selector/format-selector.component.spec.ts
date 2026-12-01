import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { FormatSelectorComponent } from './format-selector.component';
import { audioFormat, inspection, mediaFormat } from '../../testing/fixtures';
import { MediaFormat } from '../../models/format.model';
import { MediaInspection } from '../../models/media.model';

describe('FormatSelectorComponent', () => {
  let fixture: ComponentFixture<FormatSelectorComponent>;
  let component: FormatSelectorComponent;

  function create(overrides: Partial<MediaInspection> = {}): HTMLElement {
    TestBed.configureTestingModule({ imports: [FormatSelectorComponent] });
    fixture = TestBed.createComponent(FormatSelectorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('inspection', inspection(overrides));
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('renders exactly the options the server reported — no client-side quality ladder', () => {
    const element = create();
    const options = element.querySelectorAll('.option');
    expect(options.length).toBe(2);
    expect(element.textContent).toContain('1080p');
    expect(element.textContent).toContain('360p');
    expect(element.textContent).not.toContain('720p');
  });

  it('never shows a format id or a codec name', () => {
    const element = create();
    expect(element.textContent).not.toContain('yt:137+140');
    expect(element.textContent).not.toContain('h264');
    expect(element.textContent).not.toContain('aac');
  });

  it('preselects the best downloadable video format', () => {
    const element = create();
    expect(component.selected()?.resolution?.label).toBe('1080p');
    expect(element.querySelector('[data-testid="selected-format"]')?.textContent).toContain('One MP4 file');
    expect(element.querySelector('[data-testid="prepare-button"]')?.textContent).toContain('Download 1080p MP4');
  });

  it('describes each option in plain language with its size', () => {
    const element = create();
    const first = element.querySelector('[data-format-id="yt:137+140"]');
    expect(first?.textContent).toContain('1080p');
    expect(first?.textContent).toContain('MP4 · Video + audio');
    expect(first?.textContent).toContain('about 100 MB');
  });

  it('selects an audio format when no video format is downloadable', () => {
    create({ formats: [mediaFormat({ downloadable: false })], audioOptions: [audioFormat()] });
    expect(component.activeTab()).toBe('audio');
    expect(component.selected()?.id).toBe('yt:140');
  });

  it('shows options the server cannot handle, but keeps them unselectable', () => {
    const element = create({ formats: [mediaFormat({ downloadable: false, id: 'yt:blocked' })], audioOptions: [] });
    const blocked = element.querySelector('[data-format-id="yt:blocked"]') as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.textContent).toContain('Too large for this server');
  });

  it('ignores clicks on a blocked option', () => {
    create({ formats: [mediaFormat(), mediaFormat({ downloadable: false, id: 'yt:blocked' })] });
    const blocked = fixture.nativeElement.querySelector('[data-format-id="yt:blocked"]') as HTMLButtonElement;
    blocked.click();
    fixture.detectChanges();
    expect(component.selected()?.id).not.toBe('yt:blocked');
  });

  it('switches between video and audio with their own counts', () => {
    const element = create();
    expect(element.querySelector('[data-testid="tab-video"]')?.textContent).toContain('2');
    expect(element.querySelector('[data-testid="tab-audio"]')?.textContent).toContain('1');

    (element.querySelector('[data-testid="tab-audio"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(component.activeTab()).toBe('audio');
    expect(element.querySelectorAll('.option').length).toBe(1);
    expect(element.textContent).toContain('128 kbps');
    expect(element.textContent).toContain('M4A · Audio only');
  });

  it('emits prepare with the selected format', () => {
    const prepared: MediaFormat[] = [];
    const element = create();
    component.prepare.subscribe((format) => prepared.push(format));

    (element.querySelector('[data-format-id="yt:18"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement).click();

    expect(prepared).toHaveLength(1);
    expect(prepared[0].id).toBe('yt:18');
  });

  it('blocks preparation with an explanation when the platform cannot download', () => {
    const element = create({
      capabilities: { ...inspection().capabilities, canCreateJob: false, download: false },
    });
    const button = element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(element.querySelector('[data-testid="prepare-blocked"]')?.textContent).toContain('switched off');
  });

  it('explains an empty tab instead of showing nothing', () => {
    create({ audioOptions: [] });
    fixture.nativeElement.querySelector('[data-testid="tab-audio"]').click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="formats-empty"]')?.textContent).toContain(
      'not available for this item',
    );
  });

  it('shows a starting state and blocks double submission while preparing', () => {
    const element = create();
    fixture.componentRef.setInput('preparing', true);
    fixture.detectChanges();

    const button = element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Starting');
  });

  it('labels a silent video honestly', () => {
    const element = create({ formats: [mediaFormat({ hasAudio: false, kind: 'video', requiresMux: false })] });
    expect(element.textContent).toContain('Video only, no sound');
  });

  it('moves the selection with the arrow keys', () => {
    const element = create();
    const first = element.querySelector('[data-format-id="yt:137+140"]') as HTMLButtonElement;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();

    expect(component.selected()?.id).toBe('yt:18');
  });

  it('skips blocked options when moving with the arrow keys', () => {
    create({
      formats: [
        mediaFormat(),
        mediaFormat({ id: 'yt:blocked', downloadable: false }),
        mediaFormat({ id: 'yt:360', resolution: { width: 640, height: 360, label: '360p' } }),
      ],
    });
    const first = fixture.nativeElement.querySelector('[data-format-id="yt:137+140"]') as HTMLButtonElement;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();

    expect(component.selected()?.id).toBe('yt:360');
  });
});
