import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MetadataService } from '../../src/services/media/metadata.service.js';
import { InspectionCache } from '../../src/services/media/inspection-cache.js';
import { ProviderError } from '../../src/utils/errors.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const FORMAT = {
  id: 'video:137',
  kind: 'video+audio',
  label: '1080p',
  container: 'mp4',
  downloadable: true,
  requiresMux: false,
};

/**
 * A provider whose engine call is counted, so the tests can prove how many platform requests one
 * inspection actually costs — the whole point of the cache.
 */
function fakeProvider({ contentId = 'abc12345678', formats = [FORMAT], fail = null, delayMs = 0 } = {}) {
  const calls = { metadata: 0, formats: 0 };
  return {
    calls,
    platform: 'youtube',
    displayName: 'YouTube',
    validateUrl: () => ({ valid: true }),
    identifyContent: async () => ({
      contentId,
      kind: 'video',
      canonicalUrl: `https://www.youtube.com/watch?v=${contentId}`,
    }),
    getProviderCapabilities: () => ({ download: true, formatDiscovery: true, limitations: [] }),
    getMetadata: async () => {
      calls.metadata += 1;
      if (delayMs) await tick(delayMs);
      return {
        title: 'Fixture video',
        author: 'Fixture',
        durationSec: 12,
        thumbnailUrl: null,
        description: null,
        publishedAt: null,
        metadataSource: 'youtube-oembed',
      };
    },
    getAvailableFormats: async () => {
      calls.formats += 1;
      if (delayMs) await tick(delayMs);
      if (fail === 'rate-limit') {
        return {
          videoFormats: [],
          audioFormats: [],
          limitations: ['The media platform is temporarily limiting requests from this server. Please try again shortly.'],
          discoveryFailed: true,
          category: 'RATE_LIMITED',
          retryable: true,
          retryAfterSec: 60,
        };
      }
      return { videoFormats: formats, audioFormats: [], limitations: [] };
    },
  };
}

function service({ provider, cache } = {}) {
  const instance = provider ?? fakeProvider();
  return {
    provider: instance,
    metadata: new MetadataService({
      registry: { detect: () => instance },
      config: { INSPECT_TIMEOUT_MS: 5_000, INSPECT_CACHE_TTL_MS: 60_000, INSPECT_CACHE_MAX_ENTRIES: 50 },
      logger: null,
      cache,
    }),
  };
}

describe('MetadataService inspection cache', () => {
  it('costs one platform call for repeated inspections of the same video', async () => {
    const { provider, metadata } = service();
    const first = await metadata.inspect('https://www.youtube.com/watch?v=abc12345678');
    const second = await metadata.inspect('https://www.youtube.com/watch?v=abc12345678');

    assert.equal(provider.calls.formats, 1, 'the catalogue must come from the cache the second time');
    assert.equal(provider.calls.metadata, 1);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(second.title, first.title);
    assert.equal(second.formats.length, 1);
  });

  it('collapses concurrent inspections of the same video into one platform call', async () => {
    const { provider, metadata } = service({ provider: fakeProvider({ delayMs: 10 }) });
    const url = 'https://www.youtube.com/watch?v=abc12345678';
    const results = await Promise.all([
      metadata.inspect(url, { signal: new AbortController().signal }),
      metadata.inspect(url, { signal: new AbortController().signal }),
      metadata.inspect(url),
    ]);
    assert.equal(provider.calls.formats, 1, 'three callers, one engine dump');
    assert.deepEqual(results.map((entry) => entry.formats.length), [1, 1, 1]);
  });

  it('does not cache a failed discovery, so the next attempt really retries', async () => {
    const provider = fakeProvider({ fail: 'rate-limit' });
    const { metadata } = service({ provider });
    const url = 'https://www.youtube.com/watch?v=abc12345678';

    const first = await metadata.inspect(url);
    assert.equal(first.discovery.status, 'failed');
    assert.equal(first.discovery.category, 'RATE_LIMITED');
    assert.equal(first.downloadable, false);

    const second = await metadata.inspect(url);
    assert.equal(provider.calls.formats, 2, 'a transient platform failure must not be pinned in cache');
    assert.equal(second.cached, false);
  });

  it('does not share results between different videos or platforms', async () => {
    let current = 'aaa00000001';
    const provider = fakeProvider({ contentId: current });
    provider.identifyContent = async () => ({ contentId: current, kind: 'video', canonicalUrl: `https://www.youtube.com/watch?v=${current}` });
    const { metadata } = service({ provider });

    await metadata.inspect('https://www.youtube.com/watch?v=aaa00000001');
    current = 'bbb00000002';
    await metadata.inspect('https://www.youtube.com/watch?v=bbb00000002');
    assert.equal(provider.calls.formats, 2);
  });

  it('can be switched off with INSPECT_CACHE_TTL_MS=0', async () => {
    const provider = fakeProvider();
    const metadata = new MetadataService({
      registry: { detect: () => provider },
      config: { INSPECT_TIMEOUT_MS: 5_000, INSPECT_CACHE_TTL_MS: 0, INSPECT_CACHE_MAX_ENTRIES: 0 },
      logger: null,
    });
    await metadata.inspect('https://www.youtube.com/watch?v=abc12345678');
    await metadata.inspect('https://www.youtube.com/watch?v=abc12345678');
    assert.equal(provider.calls.formats, 2);
  });
});

describe('MetadataService.resolveFormat', () => {
  it('reuses the cached catalogue instead of asking the platform again', async () => {
    const { provider, metadata } = service();
    const url = 'https://www.youtube.com/watch?v=abc12345678';
    await metadata.inspect(url);

    const resolved = await metadata.resolveFormat(url, 'video:137');
    assert.equal(resolved.format.id, 'video:137');
    assert.equal(provider.calls.formats, 1, 'job creation must not trigger a second discovery');
  });

  it('surfaces the real failure category instead of "format not available"', async () => {
    const { metadata } = service({ provider: fakeProvider({ fail: 'rate-limit' }) });
    await assert.rejects(
      () => metadata.resolveFormat('https://www.youtube.com/watch?v=abc12345678', 'video:137'),
      (error) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, 'RATE_LIMITED');
        assert.equal(error.status, 503, 'a throttle is a 503-with-Retry-After, not a generic 502');
        assert.equal(error.details.retryAfterSec, 60);
        assert.match(error.message, /temporarily limiting/);
        return true;
      },
    );
  });

  it('rejects an unknown format id with the available ids', async () => {
    const { metadata } = service();
    await assert.rejects(
      () => metadata.resolveFormat('https://www.youtube.com/watch?v=abc12345678', 'video:999'),
      (error) => error.code === 'UNSUPPORTED_URL' && error.details.available.includes('video:137'),
    );
  });
});
