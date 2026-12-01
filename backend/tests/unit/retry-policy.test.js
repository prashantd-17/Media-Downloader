import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_RETRY_POLICY, backoffDelay, planRetry } from '../../src/services/processing/retry-policy.js';

/**
 * Retry behaviour is decided by a pure function so it can be proven deterministically: the clock and
 * the random source are injected, which means these tests assert exact numbers instead of "eventually".
 */
describe('backoffDelay', () => {
  it('grows exponentially and stops at the configured ceiling', () => {
    // random() = 1 removes jitter, exposing the deterministic exponential curve.
    const one = () => 1;
    const opts = { baseMs: 1_000, maxMs: 8_000, random: one };
    assert.equal(backoffDelay(1, opts), 1_000);
    assert.equal(backoffDelay(2, opts), 2_000);
    assert.equal(backoffDelay(3, opts), 4_000);
    assert.equal(backoffDelay(4, opts), 8_000);
    assert.equal(backoffDelay(9, opts), 8_000, 'never exceeds maxMs');
  });

  it('applies jitter inside a bounded envelope', () => {
    const opts = { baseMs: 1_000, maxMs: 10_000 };
    const samples = [0, 0.25, 0.5, 0.75, 0.999].map((value) => backoffDelay(1, { ...opts, random: () => value }));
    for (const sample of samples) {
      assert.ok(sample >= 500 && sample <= 1_000, `jitter must stay within [50%, 100%] of the step, got ${sample}`);
    }
    assert.equal(new Set(samples).size, samples.length, 'a fleet must not retry in lockstep');
  });
});

describe('planRetry', () => {
  const nowMs = 1_000_000;
  const deadlineAt = nowMs + 45_000;

  it('retries only evidence-backed transient categories', () => {
    const base = { attempt: 1, maxAttempts: 2, nowMs, deadlineAt, random: () => 1 };
    assert.equal(planRetry({ ...base, category: 'RATE_LIMITED' }).retry, true);
    assert.equal(planRetry({ ...base, category: 'NETWORK_ERROR' }).retry, true);
    for (const permanent of ['VIDEO_UNAVAILABLE', 'UNSUPPORTED_CONTENT', 'EXTRACTION_FAILED', 'EMPTY_FORMATS', 'PLAYER_CHALLENGE_FAILED', 'PROCESS_FAILED', 'EXTRACTION_TIMEOUT']) {
      const decision = planRetry({ ...base, category: permanent });
      assert.equal(decision.retry, false, `${permanent} must never be retried automatically`);
      assert.match(decision.reason, /^not-retryable/);
    }
    assert.equal(planRetry({ ...base, category: null }).retry, false);
  });

  it('stops at the attempt cap', () => {
    const decision = planRetry({ category: 'RATE_LIMITED', attempt: 2, maxAttempts: 2, nowMs, deadlineAt });
    assert.equal(decision.retry, false);
    assert.equal(decision.reason, 'attempts-exhausted');
  });

  it('honours Retry-After when the platform sends one', () => {
    const decision = planRetry({
      category: 'RATE_LIMITED',
      attempt: 1,
      maxAttempts: 3,
      retryAfterSec: 5,
      nowMs,
      deadlineAt,
      random: () => 1,
    });
    assert.equal(decision.retry, true);
    assert.equal(decision.delayMs, 5_000);
    assert.equal(decision.reason, 'retry-after');
  });

  it('refuses a Retry-After longer than it is willing to hold a request open', () => {
    const decision = planRetry({
      category: 'RATE_LIMITED',
      attempt: 1,
      maxAttempts: 3,
      retryAfterSec: 3_600,
      nowMs,
      deadlineAt: nowMs + 45_000,
      maxMs: 15_000,
    });
    assert.equal(decision.retry, false, 'retrying early would deepen the limit');
    assert.equal(decision.reason, 'retry-after-exceeds-max');
  });

  it('never starts an attempt it cannot finish inside the caller deadline', () => {
    const late = planRetry({
      category: 'NETWORK_ERROR',
      attempt: 1,
      maxAttempts: 2,
      nowMs: deadlineAt - 2_000,
      deadlineAt,
      minAttemptMs: 4_000,
      random: () => 1,
    });
    assert.equal(late.retry, false);
    assert.equal(late.reason, 'deadline');
  });

  it('uses a conservative default policy', () => {
    assert.equal(DEFAULT_RETRY_POLICY.maxAttempts, 2, 'two attempts total, not two retries');
    assert.ok(DEFAULT_RETRY_POLICY.maxMs <= 15_000);
  });
});
