import { Injectable, inject } from '@angular/core';
import { Observable, catchError, finalize, shareReplay, throwError } from 'rxjs';
import { ApiService } from './api.service';
import { MediaInspection } from '../../models/media.model';
import { HealthReport } from '../../models/health.model';

/**
 * Media inspection + capability discovery.
 *
 * Duplicate protection: while a request for the same URL is in flight, the exact same observable
 * is returned to every caller, so double-clicking "Inspect" can never start two inspections.
 */
@Injectable({ providedIn: 'root' })
export class MediaService {
  private readonly api = inject(ApiService);
  private readonly inFlight = new Map<string, Observable<MediaInspection>>();
  private health$: Observable<HealthReport> | null = null;

  inspect(url: string): Observable<MediaInspection> {
    const key = url.trim();
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const request$ = this.api.post<MediaInspection>('/media/inspect', { url: key }).pipe(
      finalize(() => this.inFlight.delete(key)),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    this.inFlight.set(key, request$);
    return request$;
  }

  /**
   * Platform capabilities + service health, cached for the session and refreshable.
   *
   * `refCount: false` matters here: the report must survive every subscriber going away, otherwise
   * the next caller would hit the network again. A failed request clears the cache so a retry works.
   */
  health(refresh = false): Observable<HealthReport> {
    if (!this.health$ || refresh) {
      this.health$ = this.api.get<HealthReport>('/health').pipe(
        catchError((error: unknown) => {
          this.health$ = null;
          return throwError(() => error);
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.health$;
  }

  /** Clears caches (used by the "retry connection" action). */
  reset(): void {
    this.health$ = null;
    this.inFlight.clear();
  }
}
