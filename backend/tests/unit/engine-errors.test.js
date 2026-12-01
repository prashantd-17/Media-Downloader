import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUTO_RETRY_CATEGORIES,
  ENGINE_CATEGORIES,
  classifyEngineFailure,
  describeRetryAfter,
  extractEngineEvidence,
  terminalErrorLine,
} from '../../src/services/processing/engine-errors.js';

/**
 * The taxonomy is the contract between "what the platform did" and "what the user is told", so it is
 * tested directly — no subprocess, no timers.
 */
describe('classifyEngineFailure', () => {
  it('covers exactly the nine documented categories', () => {
    assert.deepEqual(Object.keys(ENGINE_CATEGORIES).sort(), [
      'EMPTY_FORMATS',
      'EXTRACTION_FAILED',
      'EXTRACTION_TIMEOUT',
      'NETWORK_ERROR',
      'PLAYER_CHALLENGE_FAILED',
      'PROCESS_FAILED',
      'RATE_LIMITED',
      'UNSUPPORTED_CONTENT',
      'VIDEO_UNAVAILABLE',
    ]);
  });

  it('claims RATE_LIMITED only with evidence', () => {
    const throttled = classifyEngineFailure('ERROR: [youtube] abc: HTTP Error 429: Too Many Requests');
    assert.equal(throttled.category, 'RATE_LIMITED');
    assert.equal(throttled.evidence.httpStatus, 429);
    assert.equal(throttled.retryable, true);

    // The word "limit" alone is not evidence: this is a filesize complaint, not throttling.
    const filesize = classifyEngineFailure('ERROR: file is larger than max-filesize limit of 512M');
    assert.notEqual(filesize.category, 'RATE_LIMITED');

    // Nor is an unrelated line that merely contains the word "rate".
    const unrelated = classifyEngineFailure('ERROR: [youtube] abc: unable to parse rate table');
    assert.notEqual(unrelated.category, 'RATE_LIMITED');
  });

  it('treats a bare "429 Too Many Requests" as rate limiting, without the \"http error\" prefix', () => {
    const result = classifyEngineFailure('ERROR: unable to download video data: 429 Too Many Requests');
    assert.equal(result.category, 'RATE_LIMITED');
    assert.equal(result.evidence.httpStatus, 429);
  });

  it('separates a bot check from a private video', () => {
    const bot = classifyEngineFailure("ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser");
    assert.equal(bot.category, 'PLAYER_CHALLENGE_FAILED');
    assert.equal(bot.reason, 'bot-check');
    assert.equal(bot.retryable, false, 'a bot check does not pass on retry');

    const priv = classifyEngineFailure('ERROR: [youtube] abc: Private video. Sign in if you have been granted access');
    assert.equal(priv.category, 'VIDEO_UNAVAILABLE');
    assert.equal(priv.reason, 'private');
  });

  it('prefers the terminal ERROR line over earlier warnings', () => {
    const stderr = [
      'WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default',
      'ERROR: [youtube] abc: Private video. Sign in if you have been granted access',
    ].join('\n');
    const result = classifyEngineFailure(stderr);
    assert.equal(result.category, 'VIDEO_UNAVAILABLE', 'the warning must not outrank the real failure');
    assert.equal(terminalErrorLine(stderr), 'ERROR: [youtube] abc: Private video. Sign in if you have been granted access');
  });

  it('reports the missing JS runtime as the cause of an empty catalogue', () => {
    const stderr = [
      'WARNING: [youtube] No supported JavaScript runtime could be found. Only deno is enabled by default',
      'ERROR: [youtube] abc: No video formats found!',
    ].join('\n');
    const result = classifyEngineFailure(stderr);
    assert.equal(result.category, 'PLAYER_CHALLENGE_FAILED');
    assert.equal(result.reason, 'js-runtime');
  });

  it('classifies timeouts, empty output and malformed payloads distinctly', () => {
    assert.equal(classifyEngineFailure('', { timedOut: true }).category, 'EXTRACTION_TIMEOUT');
    assert.equal(classifyEngineFailure('', { exitCode: 0 }).category, 'EMPTY_FORMATS');
    assert.equal(classifyEngineFailure('', { malformedJson: true }).category, 'PROCESS_FAILED');
    assert.equal(classifyEngineFailure('', { spawnFailed: true }).category, 'PROCESS_FAILED');
    assert.equal(classifyEngineFailure('Traceback (most recent call last): ...', { exitCode: 3 }).category, 'EXTRACTION_FAILED');
  });

  it('never puts engine internals into the user-facing message', () => {
    const result = classifyEngineFailure('ERROR: [youtube] abc: HTTP Error 429: Too Many Requests\n  File "/usr/local/bin/yt-dlp", line 12');
    assert.doesNotMatch(result.message, /\/usr\/local|Traceback|line 12/);
    assert.match(result.message, /temporarily limiting/);
  });

  it('exposes only the transient categories to automatic retries', () => {
    assert.deepEqual([...AUTO_RETRY_CATEGORIES].sort(), ['NETWORK_ERROR', 'RATE_LIMITED']);
  });
});

describe('extractEngineEvidence', () => {
  it('reads HTTP status and Retry-After out of stderr', () => {
    const evidence = extractEngineEvidence('ERROR: HTTP Error 503: Service Unavailable (retry-after: 30)');
    assert.equal(evidence.httpStatus, 503);
    assert.equal(evidence.retryAfterSec, 30);
  });

  it('returns nulls when there is no evidence', () => {
    assert.deepEqual(extractEngineEvidence('ERROR: Private video'), { httpStatus: null, retryAfterSec: null });
    assert.deepEqual(extractEngineEvidence(undefined), { httpStatus: null, retryAfterSec: null });
  });
});

describe('describeRetryAfter', () => {
  it('phrases the wait in the largest sensible unit', () => {
    assert.equal(describeRetryAfter(45), ' Try again in about 45 seconds.');
    assert.equal(describeRetryAfter(120), ' Try again in about 2 minutes.');
    assert.equal(describeRetryAfter(1), ' Try again in about 1 seconds.');
    assert.equal(describeRetryAfter(null), '');
  });
});
