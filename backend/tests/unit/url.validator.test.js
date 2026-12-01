import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inspectRequestSchema, createJobRequestSchema, jobParamsSchema, formatIdSchema, parseOrThrow } from '../../src/validators/url.validator.js';
import { ValidationError } from '../../src/utils/errors.js';

describe('url validator', () => {
  describe('valid URLs', () => {
    const valid = [
      'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
      'https://youtu.be/aqz-KE-bpKQ',
      'https://www.youtube.com/shorts/aqz-KE-bpKQ?si=abc',
      'https://www.instagram.com/reel/C1a2B3c4D5e/',
      'http://localhost:4200/fixture',
    ];

    for (const url of valid) {
      it(`accepts ${url}`, () => {
        const parsed = parseOrThrow(inspectRequestSchema, { url });
        assert.equal(parsed.url, url);
      });
    }

    it('trims surrounding whitespace', () => {
      const parsed = parseOrThrow(inspectRequestSchema, { url: '  https://youtu.be/aqz-KE-bpKQ  ' });
      assert.equal(parsed.url, 'https://youtu.be/aqz-KE-bpKQ');
    });
  });

  describe('invalid payloads', () => {
    const cases = [
      { url: '', reason: 'empty' },
      { url: 'not a url', reason: 'no protocol' },
      { url: 'youtube.com/watch?v=abc', reason: 'missing scheme' },
      { url: 'ftp://example.com/file', reason: 'wrong protocol' },
      { url: 'file:///etc/passwd', reason: 'file scheme' },
      { url: 'https://user:secret@example.com/x', reason: 'embedded credentials' },
      { url: 'https://example.com/a b', reason: 'whitespace' },
      { url: `https://example.com/${'a'.repeat(2100)}`, reason: 'too long' },
      { url: 42, reason: 'wrong type' },
      { reason: 'missing field' },
    ];

    for (const { url, reason } of cases) {
      it(`rejects: ${reason}`, () => {
        assert.throws(() => parseOrThrow(inspectRequestSchema, url === undefined ? {} : { url }), ValidationError);
      });
    }

    it('rejects unknown fields (strict schema)', () => {
      assert.throws(
        () => parseOrThrow(inspectRequestSchema, { url: 'https://youtu.be/aqz-KE-bpKQ', extra: true }),
        ValidationError,
      );
    });

    it('reports per-field details', () => {
      try {
        parseOrThrow(inspectRequestSchema, { url: '' });
        assert.fail('should have thrown');
      } catch (error) {
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.status, 400);
        assert.ok(Array.isArray(error.details));
        assert.equal(error.details[0].field, 'url');
        assert.match(error.details[0].message, /required/i);
      }
    });
  });

  describe('job creation payload', () => {
    it('accepts url + formatId', () => {
      const parsed = parseOrThrow(createJobRequestSchema, {
        url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
        formatId: 'yt:137+bestaudio',
      });
      assert.equal(parsed.formatId, 'yt:137+bestaudio');
    });

    it('rejects a missing formatId', () => {
      assert.throws(
        () => parseOrThrow(createJobRequestSchema, { url: 'https://youtu.be/aqz-KE-bpKQ' }),
        ValidationError,
      );
    });

    it('rejects segment traversal disguised as a format id', () => {
      for (const formatId of ['../../etc/passwd', 'yt:; rm -rf /', '-f', 'yt:$(whoami)', 'a'.repeat(200)]) {
        assert.throws(() => formatIdSchema.parse(formatId), 'expected rejection for ' + formatId);
      }
    });

    it('rejects a malformed job id', () => {
      assert.throws(() => parseOrThrow(jobParamsSchema, { jobId: 'nope' }), ValidationError);
      assert.doesNotThrow(() => parseOrThrow(jobParamsSchema, { jobId: 'job_abc123def456' }));
    });
  });
});
