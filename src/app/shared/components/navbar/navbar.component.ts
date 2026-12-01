import { ChangeDetectionStrategy, Component, HostListener, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { IconComponent } from '../icon/icon.component';
import { ThemeService } from '../../../core/services/theme.service';

interface NavLink {
  label: string;
  path: string;
  fragment: string;
}

@Component({
  selector: 'md-navbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, IconComponent],
  templateUrl: './navbar.component.html',
  styleUrl: './navbar.component.scss',
})
export class NavbarComponent {
  private readonly themeService = inject(ThemeService);

  readonly theme = this.themeService.theme;
  readonly mobileOpen = signal(false);

  readonly links: NavLink[] = [
    { label: 'Home', path: '/', fragment: 'top' },
    { label: 'Platforms', path: '/', fragment: 'platforms' },
    { label: 'How it works', path: '/', fragment: 'how-it-works' },
    { label: 'About', path: '/', fragment: 'about' },
  ];

  toggleTheme(): void {
    const next = this.themeService.toggle();
    this.announce(next === 'dark' ? 'Dark theme enabled' : 'Light theme enabled');
  }

  toggleMenu(): void {
    this.mobileOpen.update((open) => !open);
  }

  closeMenu(): void {
    this.mobileOpen.set(false);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.closeMenu();
  }

  private announce(message: string): void {
    const region = document.getElementById('md-live-region');
    if (region) region.textContent = message;
  }
}
