import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IconComponent } from '../icon/icon.component';
import { PlatformService } from '../../../core/services/platform.service';
import { APP_VERSION } from '../../../core/config/app-config';

@Component({
  selector: 'md-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, IconComponent],
  templateUrl: './footer.component.html',
  styleUrl: './footer.component.scss',
})
export class FooterComponent {
  private readonly platformService = inject(PlatformService);

  readonly version = APP_VERSION;
  readonly health = this.platformService.health;
  readonly statusLabel = computed(() => {
    const status = this.health()?.status;
    if (!status) return 'status unknown';
    return status === 'ok' ? 'all systems operational' : status === 'degraded' ? 'limited capability' : 'service unavailable';
  });
  readonly statusTone = computed(() => {
    const status = this.health()?.status;
    return status === 'ok' ? 'ok' : status === 'degraded' ? 'warn' : status === 'down' ? 'bad' : 'unknown';
  });
  readonly year = new Date().getFullYear();
}
