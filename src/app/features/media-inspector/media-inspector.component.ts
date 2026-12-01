import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PlatformService } from '../../core/services/platform.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlatformId } from '../../models/media.model';

/**
 * The URL entry point: reactive form, clipboard paste, instant platform identification and
 * inline validation. All network work is delegated to the parent via `inspectUrl`.
 */
@Component({
  selector: 'md-media-inspector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, IconComponent],
  templateUrl: './media-inspector.component.html',
  styleUrl: './media-inspector.component.scss',
})
export class MediaInspectorComponent {
  private readonly platformService = inject(PlatformService);
  private readonly notifications = inject(NotificationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly loading = input(false);
  readonly serverError = input<string | null>(null);

  readonly inspectUrl = output<string>();

  readonly form = new FormGroup({
    url: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(2048),
        Validators.pattern(/^https?:\/\/\S+$/i),
      ],
    }),
  });

  readonly pasting = signal(false);
  readonly submitted = signal(false);
  readonly detected = signal<PlatformId | null>(null);
  readonly supportedPlatforms = computed(() => this.platformService.providers());

  readonly urlControl = this.form.controls.url;

  constructor() {
    // Live platform identification while typing. Driven by the control's value stream rather than
    // an effect: the control value is not a signal, so an effect would never re-run.
    this.urlControl.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => this.detected.set(this.platformService.detect(value)));
  }

  get showRequiredError(): boolean {
    return this.submitted() && this.urlControl.hasError('required');
  }

  get showFormatError(): boolean {
    return this.submitted() && !this.urlControl.hasError('required') && this.urlControl.invalid;
  }

  readonly detectedLabel = computed<string | null>(() => {
    const platform = this.detected();
    if (!platform) return null;
    return this.platformService.capabilitiesFor(platform)?.displayName ?? platform;
  });

  readonly detectedCanDownload = computed<boolean | null>(() => {
    const platform = this.detected();
    if (!platform) return null;
    return this.platformService.capabilitiesFor(platform)?.download ?? null;
  });

  submit(): void {
    this.submitted.set(true);
    this.urlControl.markAsTouched();
    const value = this.urlControl.value.trim();
    if (this.urlControl.invalid || !value) {
      this.urlControl.setValue(value);
      return;
    }
    this.inspectUrl.emit(value);
  }

  async paste(): Promise<void> {
    if (this.pasting()) return;
    this.pasting.set(true);
    try {
      const text = await navigator.clipboard?.readText?.();
      if (!text) {
        this.notifications.warning('Your clipboard is empty.', 'Copy a media link first.');
        return;
      }
      this.urlControl.setValue(text.trim());
      this.urlControl.markAsDirty();
      this.notifications.info('Link pasted from clipboard.');
      if (!this.loading() && this.urlControl.valid) this.submit();
    } catch {
      this.notifications.warning(
        'Clipboard access was blocked by the browser.',
        'Paste the link with Ctrl/Cmd + V instead.',
      );
    } finally {
      this.pasting.set(false);
    }
  }

  clear(): void {
    this.form.reset({ url: '' });
    this.submitted.set(false);
    this.detected.set(null);
    this.urlControl.markAsUntouched();
  }
}
