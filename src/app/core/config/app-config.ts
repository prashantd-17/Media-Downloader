import { InjectionToken } from '@angular/core';
import { environment } from '../../../environments/environment';

/** Shape of the optional runtime configuration file (`public/config.js`). */
export interface RuntimeConfig {
  apiBaseUrl?: string;
}

declare global {
  interface Window {
    __MEDIADOCK_CONFIG__?: RuntimeConfig;
  }
}

/**
 * Resolution order: runtime config file → build-time environment → same-origin `/api`.
 * This is why no component or service ever needs a hardcoded host.
 */
export function resolveApiBaseUrl(runtime: RuntimeConfig | undefined = globalThis.window?.__MEDIADOCK_CONFIG__): string {
  const runtimeValue = typeof runtime?.apiBaseUrl === 'string' ? runtime.apiBaseUrl.trim() : '';
  const buildValue = typeof environment.apiBaseUrl === 'string' ? environment.apiBaseUrl.trim() : '';
  const value = runtimeValue || buildValue || '/api';
  return value.replace(/\/+$/, '');
}

export const API_BASE_URL = new InjectionToken<string>('API_BASE_URL', {
  providedIn: 'root',
  factory: () => resolveApiBaseUrl(),
});

export const APP_VERSION = environment.version;
