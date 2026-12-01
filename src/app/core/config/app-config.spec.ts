import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from './app-config';

describe('resolveApiBaseUrl', () => {
  it('prefers the runtime config file', () => {
    expect(resolveApiBaseUrl({ apiBaseUrl: 'https://api.example.com/api' })).toBe('https://api.example.com/api');
  });

  it('trims surrounding whitespace and trailing slashes', () => {
    expect(resolveApiBaseUrl({ apiBaseUrl: '  https://api.example.com/api///  ' })).toBe('https://api.example.com/api');
  });

  it('ignores an empty runtime value and falls back to the build environment', () => {
    expect(resolveApiBaseUrl({ apiBaseUrl: '   ' })).toBe('/api');
    expect(resolveApiBaseUrl({})).toBe('/api');
  });

  it('falls back to the same-origin path when no config exists at all', () => {
    expect(resolveApiBaseUrl(undefined)).toBe('/api');
  });
});
