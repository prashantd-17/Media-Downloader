import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { IconComponent } from '../../shared/components/icon/icon.component';
import { PlatformService } from '../../core/services/platform.service';
import { NotificationService } from '../../core/services/notification.service';
import { PlatformId } from '../../models/media.model';

/**
 * The URL field — the most important control on the page.
 *
 * Everything about the network lives in the parent (`inspectUrl`); this component only handles the
 * value, instant platform recognition, clipboard paste and inline validation.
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

  private readonly inputRef = viewChild<ElementRef<HTMLInputElement>>('urlInput');

  readonly loading = input(false);
  readonly serverError = input<string | null>(null);

  readonly inspectUrl = output<string>();

  readonly form = new FormGroup({
    url: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(2048), Validators.pattern(/^https?:\/\/\S+$/i)],
    }),
  });

  readonly pasting = signal(false);
  readonly submitted = signal(false);
  readonly detected = signal<PlatformId | null>(null);
  readonly supportedPlatforms = computed(() => this.platformService.providers());

  readonly urlControl = this.form.controls.url;
  readonly hasValue = signal(false);

  constructor() {
    this.urlControl.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((value) => {
      this.detected.set(this.platformService.detect(value));
      this.hasValue.set(value.trim().length > 0);
    });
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
        this.notifications.warning('Your clipboard is empty', 'Copy a video link first, then try again.');
        return;
      }
      this.urlControl.setValue(text.trim());
      this.urlControl.markAsDirty();
      if (!this.loading() && this.urlControl.valid) this.submit();
    } catch {
      this.notifications.warning(
        'Clipboard access was blocked',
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
    this.hasValue.set(false);
    this.urlControl.markAsUntouched();
  }

  focus(): void {
    const element = this.inputRef()?.nativeElement;
    element?.focus();
    element?.select();
  }
}
