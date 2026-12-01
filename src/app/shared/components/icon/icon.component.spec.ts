import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { IconComponent } from './icon.component';
import { ICONS } from './icon-paths';

describe('IconComponent', () => {
  function render(name: keyof typeof ICONS, size?: number, label?: string) {
    const fixture = TestBed.createComponent(IconComponent);
    fixture.componentRef.setInput('name', name);
    if (size !== undefined) fixture.componentRef.setInput('size', size);
    if (label !== undefined) fixture.componentRef.setInput('label', label);
    fixture.detectChanges();
    return fixture;
  }

  it('renders the geometry defined for the icon', () => {
    const fixture = render('download');
    const paths = fixture.nativeElement.querySelectorAll('path');
    expect(paths.length).toBe(ICONS.download.paths.length);
  });

  it('applies the requested size', () => {
    const fixture = render('alert', 15);
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    expect(svg.getAttribute('width')).toBe('15');
    expect(svg.getAttribute('height')).toBe('15');
  });

  it('is decorative unless a label is supplied', () => {
    const decorative = render('info');
    const decorativeSvg: SVGSVGElement = decorative.nativeElement.querySelector('svg');
    expect(decorativeSvg.getAttribute('aria-hidden')).toBe('true');
    expect(decorativeSvg.getAttribute('role')).toBeNull();

    const labelled = render('info', 18, 'Information');
    const labelledSvg: SVGSVGElement = labelled.nativeElement.querySelector('svg');
    expect(labelledSvg.getAttribute('role')).toBe('img');
    expect(labelledSvg.getAttribute('aria-label')).toBe('Information');
  });

  it('uses a fill instead of a stroke for filled brand marks', () => {
    const fixture = render('youtube');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    expect(svg.getAttribute('fill')).toBe('currentColor');
    expect(svg.getAttribute('stroke')).toBe('none');
  });

  it('renders circles for icons built from them', () => {
    const fixture = render('sun');
    expect(fixture.nativeElement.querySelectorAll('circle').length).toBe(ICONS.sun.circles?.length ?? 0);
  });
});
