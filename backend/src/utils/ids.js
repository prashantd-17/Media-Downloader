import { randomBytes, randomUUID } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** URL-safe, sortable-enough unique job id. */
export function createJobId() {
  const time = Date.now().toString(36);
  const random = randomBytes(10);
  let suffix = '';
  for (const byte of random) suffix += ALPHABET[byte % ALPHABET.length];
  return `job_${time}${suffix}`;
}

/** Opaque capability token issued to the client that created a job. */
export function createAccessToken() {
  return randomBytes(24).toString('base64url');
}

export function isJobId(value) {
  return typeof value === 'string' && /^job_[0-9a-z]{10,40}$/.test(value);
}

export function uuid() {
  return randomUUID();
}

/** Constant-time-ish comparison for short opaque tokens. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}
