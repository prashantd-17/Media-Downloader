import { HttpInterceptorFn } from '@angular/common/http';

/**
 * Attaches a correlation id to every API call so a client-side failure can be matched to the
 * backend's structured log entry (`requestId` in the error envelope and in `x-request-id`).
 */
export const requestIdInterceptor: HttpInterceptorFn = (request, next) => {
  if (!request.url.includes('/api')) return next(request);

  const requestId =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  return next(request.clone({ setHeaders: { 'x-request-id': requestId } }));
};
