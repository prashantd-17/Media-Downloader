import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaInspectorComponent } from './media-inspector.component';
import { PlatformService } from '../../core/services/platform.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlatformServiceStub } from '../../testing/test-doubles';
import { healthReport, capabilities } from '../../testing/fixtures';

class NotificationStub {
  messages: { kind: string; message: string }[] = [];
  info(message: string) { this.messages.push({ kind: 'info', message }); return 1; }
  warning(message: string) { this.messages.push({ kind: 'warning', message }); return 2; }
  error(message: string) { this.messages.push({ kind: 'error', message }); return 3; }
  success(message: string) { this.messages.push({ kind: 'success', message }); return 4; }
  dismiss() { /* no-op */ }
  clear() { this.messages = []; }
}

describe('MediaInspectorComponent', () => {
  let fixture: ComponentFixture<MediaInspectorComponent>;
  let component: MediaInspectorComponent;
  let platform: PlatformServiceStub;
  let notifications: NotificationStub;

  beforeEach(() => {
    platform = new PlatformServiceStub();
    notifications = new NotificationStub();
    TestBed.configureTestingModule({
      imports: [MediaInspectorComponent],
      providers: [
        { provide: PlatformService, useValue: platform },
        { provide: NotificationService, useValue: notifications },
      ],
    });
    fixture = TestBed.createComponent(MediaInspectorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  function typeUrl(value: string): void {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('[data-testid="url-input"]');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('renders a labelled, accessible input with a submit action', () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('[data-testid="url-input"]');
    const label = fixture.nativeElement.querySelector('label[for="md-url-input"]');
    expect(label?.textContent).toContain('Video link');
    expect(input.type).toBe('url');
    expect(fixture.nativeElement.querySelector('[data-testid="inspect-button"]')).toBeTruthy();
  });

  it('rejects an empty submission and shows the required message', () => {
    const emitted: string[] = [];
    component.inspectUrl.subscribe((url) => emitted.push(url));

    fixture.nativeElement.querySelector('[data-testid="inspect-button"]').click();
    fixture.detectChanges();

    expect(emitted).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('Please enter a valid video link.');
  });

  it('rejects a malformed link instead of sending it to the API', () => {
    const emitted: string[] = [];
    component.inspectUrl.subscribe((url) => emitted.push(url));

    typeUrl('youtube.com/watch?v=abc');
    fixture.nativeElement.querySelector('[data-testid="inspect-button"]').click();
    fixture.detectChanges();

    expect(emitted).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('look like a link');
  });

  it('emits the trimmed link exactly as typed for a valid URL', () => {
    const emitted: string[] = [];
    component.inspectUrl.subscribe((url) => emitted.push(url));

    typeUrl('  https://www.youtube.com/watch?v=aqz-KE-bpKQ  ');
    fixture.nativeElement.querySelector('[data-testid="inspect-button"]').click();

    expect(emitted).toEqual(['https://www.youtube.com/watch?v=aqz-KE-bpKQ']);
  });

  it('submits on Enter through the form', () => {
    const emitted: string[] = [];
    component.inspectUrl.subscribe((url) => emitted.push(url));

    typeUrl('https://youtu.be/aqz-KE-bpKQ');
    fixture.nativeElement.querySelector('[data-testid="inspector-form"]').dispatchEvent(new Event('submit'));

    expect(emitted).toEqual(['https://youtu.be/aqz-KE-bpKQ']);
  });

  it('identifies the platform while typing, without any network call', () => {
    typeUrl('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    expect(fixture.nativeElement.querySelector('[data-testid="detected-platform"]')?.textContent).toContain('YouTube link detected');

    typeUrl('https://www.instagram.com/p/abc/');
    expect(fixture.nativeElement.querySelector('[data-testid="detected-platform"]')?.textContent).toContain('Instagram link detected');
    expect(fixture.nativeElement.querySelector('[data-testid="detected-platform"]')?.textContent).toContain('Read-only');
  });

  it('marks Instagram as metadata-only when the adapter cannot download', () => {
    platform.setHealth(
      healthReport({
        providers: [
          capabilities(),
          capabilities({
            platform: 'instagram',
            displayName: 'Instagram',
            formatDiscovery: false,
            download: false,
            audioOnly: false,
            merge: false,
          }),
        ],
      }),
    );
    fixture.detectChanges();

    typeUrl('https://www.instagram.com/p/abc/');
    const badge = fixture.nativeElement.querySelector('[data-testid="detected-platform"]');
    expect(badge?.textContent).toContain('Read-only');
  });

  it('surfaces the server error text when provided', () => {
    fixture.componentRef.setInput('serverError', 'The source did not return any formats.');
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="inspector-error"]')?.textContent).toContain(
      'The source did not return any formats.',
    );
  });

  it('disables the actions while a request is in flight', () => {
    fixture.componentRef.setInput('loading', true);
    fixture.detectChanges();

    const submit: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="inspect-button"]');
    const paste: HTMLButtonElement = fixture.nativeElement.querySelector('[data-testid="paste-button"]');
    expect(submit.disabled).toBe(true);
    expect(paste.disabled).toBe(true);
    expect(submit.textContent).toContain('Checking');
  });

  it('pastes from the clipboard and submits automatically', async () => {
    const emitted: string[] = [];
    component.inspectUrl.subscribe((url) => emitted.push(url));
    Object.assign(navigator, {
      clipboard: { readText: vi.fn().mockResolvedValue('https://youtu.be/aqz-KE-bpKQ') },
    });

    await component.paste();
    fixture.detectChanges();

    expect(emitted).toEqual(['https://youtu.be/aqz-KE-bpKQ']);
    // Pasting a link is enough: it fills the field and starts the check.
    expect(notifications.messages.some((entry) => entry.kind === 'warning')).toBe(false);
  });

  it('explains a blocked clipboard instead of failing silently', async () => {
    Object.assign(navigator, {
      clipboard: { readText: vi.fn().mockRejectedValue(new Error('denied')) },
    });

    await component.paste();

    expect(notifications.messages.at(-1)).toMatchObject({ kind: 'warning' });
    expect(notifications.messages.at(-1)?.message).toContain('Clipboard access was blocked');
  });

  it('warns when the clipboard is empty', async () => {
    Object.assign(navigator, { clipboard: { readText: vi.fn().mockResolvedValue('') } });

    await component.paste();

    expect(notifications.messages.at(-1)?.message).toContain('clipboard is empty');
  });

  it('clears the field and the detected platform', () => {
    typeUrl('https://youtu.be/aqz-KE-bpKQ');
    component.clear();
    fixture.detectChanges();

    expect(component.urlControl.value).toBe('');
    expect(fixture.nativeElement.querySelector('[data-testid="detected-platform"]')).toBeNull();
  });
});
