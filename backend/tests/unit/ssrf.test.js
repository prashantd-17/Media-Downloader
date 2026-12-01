import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  assertSafeRemoteUrl,
  configureSsrfPolicy,
  createGuardedLookup,
  hostMatchesAllowed,
  isPrivateAddress,
  isPrivateIPv4,
  isPrivateIPv6,
} from '../../src/utils/ssrf.js';
import { BlockedDestinationError, ValidationError } from '../../src/utils/errors.js';

afterEach(() => configureSsrfPolicy({ allowPrivateDestinations: false }));

describe('SSRF protection', () => {
  describe('private address detection', () => {
    const privateIps = ['127.0.0.1', '10.1.2.3', '172.16.5.5', '172.31.255.254', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1'];
    const publicIps = ['8.8.8.8', '1.1.1.1', '172.32.0.1', '93.184.216.34'];

    for (const ip of privateIps) it(`${ip} is private/reserved`, () => assert.equal(isPrivateIPv4(ip), true));
    for (const ip of publicIps) it(`${ip} is public`, () => assert.equal(isPrivateIPv4(ip), false));

    it('detects IPv6 loopback, link-local and unique-local', () => {
      assert.equal(isPrivateIPv6('::1'), true);
      assert.equal(isPrivateIPv6('fe80::1'), true);
      assert.equal(isPrivateIPv6('fd00::1'), true);
      assert.equal(isPrivateIPv6('::ffff:127.0.0.1'), true);
      assert.equal(isPrivateIPv6('2606:4700::1111'), false);
    });

    it('classifies unknown input as non-private', () => {
      assert.equal(isPrivateAddress('not-an-ip'), false);
    });
  });

  describe('assertSafeRemoteUrl', () => {
    const blocked = [
      ['http://localhost/admin', 'localhost'],
      ['https://127.0.0.1/x', 'ipv4 loopback'],
      ['https://[::1]/x', 'ipv6 loopback'],
      ['https://169.254.169.254/latest/meta-data', 'cloud metadata'],
      ['https://10.0.0.1/x', 'private range'],
      ['https://redis.internal/x', 'internal suffix'],
      ['https://metadata.google.internal/x', 'gcp metadata'],
      ['https://user:pass@example.com/x', 'credentials'],
      ['https://example.com:8443/x', 'non-standard port'],
      ['file:///etc/passwd', 'file scheme'],
      ['https://example.com/x y', 'whitespace'],
    ];

    for (const [url, label] of blocked) {
      it(`blocks ${label}`, () => {
        assert.throws(() => assertSafeRemoteUrl(url, { allowHttp: true }), (error) => {
          assert.ok(error instanceof BlockedDestinationError || error instanceof ValidationError);
          return true;
        });
      });
    }

    it('allows a normal https URL', () => {
      const url = assertSafeRemoteUrl('https://www.youtube.com/watch?v=abc');
      assert.equal(url.hostname, 'www.youtube.com');
    });

    it('blocks http unless explicitly allowed', () => {
      assert.throws(() => assertSafeRemoteUrl('http://example.com/x'), ValidationError);
      assert.doesNotThrow(() => assertSafeRemoteUrl('http://example.com/x', { allowHttp: true }));
    });

    it('enforces a provider host allowlist', () => {
      assert.throws(
        () => assertSafeRemoteUrl('https://evil.example.com/steal', { allowedHosts: ['*.googlevideo.com'] }),
        /allowlist/,
      );
      assert.doesNotThrow(() =>
        assertSafeRemoteUrl('https://rr3---sn-abc.googlevideo.com/videoplayback', { allowedHosts: ['*.googlevideo.com'] }),
      );
    });

    it('allows private destinations only when the policy opts in', () => {
      assert.throws(() => assertSafeRemoteUrl('http://127.0.0.1:8080/x', { allowHttp: true }));
      configureSsrfPolicy({ allowPrivateDestinations: true });
      assert.doesNotThrow(() => assertSafeRemoteUrl('http://127.0.0.1/x', { allowHttp: true }));
      // Metadata endpoints stay blocked even in permissive mode.
      assert.throws(() => assertSafeRemoteUrl('http://169.254.169.254/latest', { allowHttp: true }), /blocked|private/i);
    });
  });

  describe('host allowlist matching', () => {
    it('matches exact hosts and one-level wildcards', () => {
      assert.equal(hostMatchesAllowed('youtube.com', ['youtube.com']), true);
      assert.equal(hostMatchesAllowed('rr1---sn-a.googlevideo.com', ['*.googlevideo.com']), true);
      assert.equal(hostMatchesAllowed('googlevideo.com', ['*.googlevideo.com']), true);
      assert.equal(hostMatchesAllowed('evil-googlevideo.com', ['*.googlevideo.com']), false);
      assert.equal(hostMatchesAllowed('sub.youtube.com', ['youtube.com']), false);
    });
  });

  describe('guarded DNS lookup', () => {
    it('rejects a literal private address', async () => {
      const lookup = createGuardedLookup({});
      await assert.rejects(
        new Promise((resolve, reject) => lookup('127.0.0.1', {}, (error, address) => (error ? reject(error) : resolve(address)))),
        BlockedDestinationError,
      );
    });

    it('resolves a public hostname to a public address', async (t) => {
      const lookup = createGuardedLookup({});
      try {
        const address = await new Promise((resolve, reject) =>
          lookup('example.com', { all: false }, (error, resolved) => (error ? reject(error) : resolve(resolved))),
        );
        assert.equal(isPrivateAddress(address), false);
      } catch (error) {
        if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
          t.skip('DNS unavailable in this environment');
          return;
        }
        throw error;
      }
    });
  });
});
