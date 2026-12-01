import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { FormatSelectorComponent } from './format-selector.component';
import { MediaFormat } from '../../models/format.model';
import { audioFormat, inspection, mediaFormat } from '../../testing/fixtures';

describe('FormatSelectorComponent', () => {
  let fixture: ComponentFixture<FormatSelectorComponent>;
  let component: FormatSelectorComponent;

  function render(overrides = {}, preparing = false): HTMLElement {
    TestBed.configureTestingModule({ imports: [FormatSelectorComponent] });
    fixture = TestBed.createComponent(FormatSelectorComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('inspection', inspection(overrides));
    fixture.componentRef.setInput('preparing', preparing);
    fixture.detectChanges();
    return fixture.nativeElement;
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('renders exactly the rows the server reported — no client-side quality ladder', () => {
    const element = render();
    const rows = element.querySelectorAll('.row');
    expect(rows.length).toBe(2);
    expect(element.textContent).toContain('1080p');
    expect(element.textContent).toContain('360p');
  });

  it('preselects the best downloadable video format', () => {
    const element = render();
    expect(component.selected()?.resolution?.label).toBe('1080p');
    expect(element.querySelector('[data-testid="selected-format"]')?.textContent).toContain('1080p');
  });

  it('selects an audio format when no video format is downloadable', () => {
    render({
      formats: [mediaFormat({ downloadable: false })],
      audioOptions: [audioFormat()],
    });
    expect(component.activeTab()).toBe('audio');
    expect(component.selected()?.id).toBe('yt:140');
  });

  it('disables formats the server marked as not downloadable', () => {
    const element = render({
      formats: [mediaFormat(), mediaFormat({ id: 'yt:blocked', resolution: { width: 7680, height: 4320, label: '4320p' }, downloadable: false })],
    });
    const blocked = element.querySelector('[data-format-id="yt:blocked"]') as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.textContent).toContain('Not available on this server');
  });

  it('ignores clicks on a blocked format', () => {
    const selected: MediaFormat[] = [];
    render({
      formats: [mediaFormat(), mediaFormat({ id: 'yt:blocked', downloadable: false })],
    });
    component.formatSelected.subscribe((format) => selected.push(format));

    component.select(mediaFormat({ id: 'yt:blocked', downloadable: false }));

    expect(selected).toEqual([]);
    expect(component.selected()?.id).not.toBe('yt:blocked');
  });

  it('switches between video and audio tabs with their own counts', () => {
    const element = render();
    expect(element.querySelector('[data-testid="tab-video"]')?.textContent).toContain('2');
    expect(element.querySelector('[data-testid="tab-audio"]')?.textContent).toContain('1');

    (element.querySelector('[data-testid="tab-audio"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(component.activeTab()).toBe('audio');
    expect(element.querySelectorAll('.row').length).toBe(1);
    expect(element.textContent).toContain('128 kbps');
  });

  it('emits the chosen format when a row is selected', () => {
    render();
    const selected: MediaFormat[] = [];
    component.formatSelected.subscribe((format) => selected.push(format));

    (fixture.nativeElement.querySelector('[data-format-id="yt:18"]') as HTMLButtonElement).click();

    expect(selected).toHaveLength(1);
    expect(selected[0].id).toBe('yt:18');
    expect(component.selected()?.id).toBe('yt:18');
  });

  it('emits prepare with the selected format', () => {
    const element = render();
    const prepared: MediaFormat[] = [];
    component.prepare.subscribe((format) => prepared.push(format));

    (element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement).click();

    expect(prepared).toHaveLength(1);
    expect(prepared[0].id).toBe('yt:137+140');
  });

  it('blocks preparation with an explanation when the platform cannot download', () => {
    const element = render({
      downloadable: false,
      capabilities: { ...inspection().capabilities, canCreateJob: false, download: false, formatDiscovery: false },
      formats: [mediaFormat({ downloadable: false })],
      audioOptions: [],
    });
    const prepared: MediaFormat[] = [];
    component.prepare.subscribe((format) => prepared.push(format));

    const button = element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(element.querySelector('[data-testid="prepare-blocked"]')?.textContent).toContain(
      'Downloads from YouTube are switched off on this server',
    );

    button.click();
    expect(prepared).toEqual([]);
  });

  it('explains an empty tab instead of showing nothing', () => {
    render({ audioOptions: [] });
    (fixture.nativeElement.querySelector('[data-testid="tab-audio"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="formats-empty"]')?.textContent).toContain(
      'no audio option we can produce',
    );
  });

  it('shows notes for the selected format only', () => {
    const element = render();
    expect(element.querySelector('[data-testid="format-technical"]')?.textContent).toContain('never re-encoded');
  });

  it('shows a starting state and blocks double submission while preparing', () => {
    const element = render({}, true);
    const button = element.querySelector('[data-testid="prepare-button"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Starting');
  });

  it('labels silent video formats honestly', () => {
    const element = render({
      formats: [mediaFormat({ id: 'yt:silent', hasAudio: false, requiresMux: false, audioCodec: null })],
    });
    expect(element.textContent).toContain('Video only');
    expect(element.textContent).toContain('No sound');
  });

  it('marks audio-only rows with an audio badge', () => {
    render();
    (fixture.nativeElement.querySelector('[data-testid="tab-audio"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.row')?.textContent).toContain('Audio only');
  });
});
