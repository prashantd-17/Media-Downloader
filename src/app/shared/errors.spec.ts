import { describe, expect, it } from 'vitest';
import { explainError, supportReference } from './errors';
import { ApiRequestError } from '../models/api-response.model';
import type { EngineCategory } from '../models/media.model';

/**
 * Guard rail for the server taxonomy: every category the backend can emit must have human copy.
 * Without this, a new backend code silently becomes "Something went wrong" in the UI.
 */
const ENGINE_CATEGORIES: EngineCategory[] = [
  'RATE_LIMITED',
  'NETWORK_ERROR',
  'EXTRACTION_FAILED',
  'PLAYER_CHALLENGE_FAILED',
  'VIDEO_UNAVAILABLE',
  'UNSUPPORTED_CONTENT',
  'EXTRACTION_TIMEOUT',
  'EMPTY_FORMATS',
  'PROCESS_FAILED',
];

// Codes that do not map to one of the nine categories but can still reach the UI.
const OTHER_CODES = [
  'ENGINE_UNAVAILABLE',
  'ENGINE_NOT_CONFIGURED',
  'FFMPEG_UNAVAILABLE',
  'STORAGE_UNAVAILABLE',
  'QUEUE_SATURATED',
  'DOWNLOAD_TIMEOUT',
  'JOB_TIMEOUT',
  'UNSUPPORTED_URL',
  'MEDIA_UNAVAILABLE',
  'INTERNAL_ERROR',
];

describe('explainError', () => {
  it('has copy for every code the backend can emit', () => {
    for (const code of [...ENGINE_CATEGORIES, ...OTHER_CODES]) {
      const friendly = explainError({ code, message: 'server sentence' });
      expect(friendly.title, code).toBeTruthy();
      expect(friendly.message, code).toBeTruthy();
      expect(friendly.tone, code).toMatch(/^(danger|warning|info)$/);
    }
  });

  it('describes each engine category specifically, not as a generic failure', () => {
    for (const code of ENGINE_CATEGORIES) {
      const friendly = explainError({ code, message: 'server sentence' });
      expect(friendly.message, code).not.toMatch(/something went wrong/i);
      expect(friendly.message, code).not.toBe(explainError({ code: 'UNKNOWN_ERROR', message: '' }).message);
    }
  });

  it('never exposes machine codes, paths or tool names in user-facing copy', () => {
    for (const code of [...ENGINE_CATEGORIES, ...OTHER_CODES]) {
      const { title, message, hint } = explainError({ code, message: '/usr/bin/yt-dlp failed' });
      const text = `${title} ${message} ${hint ?? ''}`;
      expect(text, code).not.toMatch(/yt-dlp|HTTP Error|stderr|Traceback|\/usr\/|PROVIDER_|[A-Z_]{6,}/);
    }
  });

  it('offers a retry only where a retry can actually help', () => {
    expect(explainError({ code: 'RATE_LIMITED', message: '' }).canRetry).toBe(true);
    expect(explainError({ code: 'NETWORK_ERROR', message: '' }).canRetry).toBe(true);
    expect(explainError({ code: 'VIDEO_UNAVAILABLE', message: '' }).canRetry).toBe(false);
    expect(explainError({ code: 'UNSUPPORTED_CONTENT', message: '' }).canRetry).toBe(false);
  });

  it('falls back safely for an unknown code', () => {
    const friendly = explainError({ code: 'SOMETHING_NEW', message: 'raw internals' });
    expect(friendly.title).toBe('Something went wrong');
    expect(friendly.message).not.toContain('raw internals');
  });

  it('keeps the machine code out of the primary message and available for support', () => {
    const { code, requestId } = supportReference(new ApiRequestError('limited', 'RATE_LIMITED', 503, undefined, 'req-1'));
    expect(code).toBe('RATE_LIMITED');
    expect(requestId).toBe('req-1');
  });
});
