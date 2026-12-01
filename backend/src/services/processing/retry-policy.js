import { AUTO_RETRY_CATEGORIES } from './engine-errors.js';

/**
 * Retry policy for media-engine calls.
 *
 * Pure and injected-clock/rng on purpose: retry behaviour is the easiest thing in a backend to get
 * subtly wrong, so it is decided by a function that can be tested deterministically instead of by
 * timers buried in a subprocess wrapper.
 *
 * The policy only ever retries transient, evidence-backed categories (see AUTO_RETRY_CATEGORIES),
 * honours `Retry-After`, backs off exponentially with jitter, and refuses to start an attempt it
 * cannot finish inside the caller's deadline. It never retries a permanent failure, and it never
 * extends a request beyond the budget the caller granted.
 */

export const DEFAULT_RETRY_POLICY = Object.freeze({
  maxAttempts: 2,
  baseMs: 1_500,
  maxMs: 15_000,
  /** An attempt shorter than this is not worth starting; fail fast instead. */
  minAttemptMs: 4_000,
});

/**
 * Exponential backoff with full jitter, capped.
 *
 * @param {number} attempt 1-based attempt number that just failed
 * @param {{ baseMs?: number, maxMs?: number, random?: () => number }} [options]
 * @returns {number} delay in milliseconds
 */
export function backoffDelay(attempt, { baseMs = DEFAULT_RETRY_POLICY.baseMs, maxMs = DEFAULT_RETRY_POLICY.maxMs, random = Math.random } = {}) {
  const exponent = Math.max(0, attempt - 1);
  const capped = Math.min(maxMs, baseMs * 2 ** exponent);
  // Full jitter: spread retries so a fleet (or a queue) does not retry in lockstep.
  return Math.max(0, Math.round(capped * (0.5 + random() * 0.5)));
}

/**
 * Decides whether another attempt is allowed, and after how long.
 *
 * @param {{
 *   category: string, attempt: number, maxAttempts?: number, retryAfterSec?: number|null,
 *   nowMs: number, deadlineAt: number, minAttemptMs?: number,
 *   baseMs?: number, maxMs?: number, random?: () => number,
 * }} input
 * @returns {{ retry: boolean, delayMs: number, reason: string }}
 */
export function planRetry({
  category,
  attempt,
  maxAttempts = DEFAULT_RETRY_POLICY.maxAttempts,
  retryAfterSec = null,
  nowMs,
  deadlineAt,
  minAttemptMs = DEFAULT_RETRY_POLICY.minAttemptMs,
  baseMs = DEFAULT_RETRY_POLICY.baseMs,
  maxMs = DEFAULT_RETRY_POLICY.maxMs,
  random = Math.random,
}) {
  if (!AUTO_RETRY_CATEGORIES.has(category)) {
    return { retry: false, delayMs: 0, reason: `not-retryable:${category}` };
  }
  if (attempt >= maxAttempts) {
    return { retry: false, delayMs: 0, reason: 'attempts-exhausted' };
  }

  let delayMs = backoffDelay(attempt, { baseMs, maxMs, random });
  let reason = 'backoff';

  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    const requestedMs = retryAfterSec * 1_000;
    if (requestedMs > maxMs) {
      // The platform asked for a longer pause than we are willing to hold a request open for.
      // Retrying early would be exactly the behaviour that deepens a rate limit.
      return { retry: false, delayMs: 0, reason: 'retry-after-exceeds-max' };
    }
    delayMs = requestedMs;
    reason = 'retry-after';
  }

  if (nowMs + delayMs + minAttemptMs > deadlineAt) {
    return { retry: false, delayMs: 0, reason: 'deadline' };
  }

  return { retry: true, delayMs, reason };
}
