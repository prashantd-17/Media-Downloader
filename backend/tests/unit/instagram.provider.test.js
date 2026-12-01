import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InstagramProvider, parseInstagramUrl } from '../../src/services/media/instagram.provider.js';
import { loadConfig } from '../../src/config/env.js';
import { silentLogger } from '../../src/config/logger.js';
import { ProviderError, UnsupportedError, UnsupportedUrlError } from '../../src/utils/errors.js';

const baseConfig = { NODE_ENV: 'test', PORT: '8099' };

function provider({ token, fetchJson } = {}) {
  const config = loadConfig({ ...baseConfig, ...(token ? { INSTAGRAM_OEMBED_TOKEN: token } : {}) });
  return new InstagramProvider({ config, logger: silentLogger, fetchJson });
}

describe('parseInstagramUrl', () => {
  const valid = [
    ['https://www.instagram.com/p/C1a2B3c4D5e/', 'C1a2B3c4D5e', 'post'],
    ['https://instagram.com/reel/C1a2B3c4D5e/', 'C1a2B3c4D5e', 'reel'],
    ['https://www.instagram.com/reels/C1a2B3c4D5e', 'C1a2B3c4D5e', 'reel'],
    ['https://www.instagram.com/tv/C1a2B3c4D5e/', 'C1a2B3c4D5e', 'post'],
    ['https://www.instagram.com/stories/someone/1234567890123456789/', '1234567890123456789', 'story'],
  ];

  for (const [url, id, kind] of valid) {
    it(`parses ${url}`, () => {
      const parsed = parseInstagramUrl(url);
      assert.equal(parsed.contentId, id);
      assert.equal(parsed.kind, kind);
    });
  }

  it('rejects non-media paths and lookalike hosts', () => {
    for (const url of [
      'https://www.instagram.com/someone/',
      'https://www.instagram.com/explore/tags/cats/',
      'https://instagram.com.evil.example/p/C1a2B3c4D5e/',
      'https://www.notinstagram.com/p/C1a2B3c4D5e/',
      'https://www.instagram.com/p/ab/',
      'garbage',
    ]) {
      assert.equal(parseInstagramUrl(url), null, url);
    }
  });
});

describe('InstagramProvider', () => {
  it('declares that downloads are not supported — and does not scrape to fake it', async () => {
    const instance = provider();
    const capabilities = instance.getProviderCapabilities();
    assert.equal(capabilities.download, false);
    assert.equal(capabilities.formatDiscovery, false);
    assert.equal(capabilities.audioOnly, false);
    assert.ok(capabilities.limitations.some((note) => /no authorized public API/i.test(note)));

    const formats = await instance.getAvailableFormats({ contentId: 'C1a2B3c4D5e' });
    assert.deepEqual(formats.videoFormats, []);
    assert.deepEqual(formats.audioFormats, []);

    await assert.rejects(() => instance.getAuthorizedMediaSource({}, {}), UnsupportedError);
    await assert.rejects(() => instance.getAuthorizedMediaSource({}, {}), /scrape|authorized/i);
  });

  it('reports metadata as unavailable without a token instead of inventing it', async () => {
    const instance = provider();
    assert.equal(instance.getProviderCapabilities().metadata, false);
    await assert.rejects(
      () => instance.getMetadata({ canonicalUrl: 'https://www.instagram.com/p/C1a2B3c4D5e/' }),
      UnsupportedError,
    );
  });

  it('uses the official oEmbed API when a token is configured', async () => {
    const calls = [];
    const instance = provider({
      token: 'secret-token',
      fetchJson: async (url) => {
        calls.push(url);
        return { json: { title: 'A reel', author_name: 'someone', thumbnail_url: 'https://cdn.example/thumb.jpg' } };
      },
    });
    const metadata = await instance.getMetadata({ canonicalUrl: 'https://www.instagram.com/reel/C1a2B3c4D5e/' });
    assert.equal(metadata.title, 'A reel');
    assert.equal(metadata.durationSec, null, 'duration must not be guessed');
    assert.equal(metadata.metadataSource, 'instagram-oembed');
    assert.ok(calls[0].startsWith('https://graph.facebook.com/'));
  });

  it('maps an oEmbed error payload to a provider error', async () => {
    const instance = provider({ token: 't', fetchJson: async () => ({ json: { error: { message: 'Invalid token' } } }) });
    await assert.rejects(() => instance.getMetadata({ canonicalUrl: 'https://www.instagram.com/p/C1a2B3c4D5e/' }), ProviderError);
  });

  it('maps an empty oEmbed payload to a provider error', async () => {
    const instance = provider({ token: 't', fetchJson: async () => ({ json: {} }) });
    await assert.rejects(() => instance.getMetadata({ canonicalUrl: 'https://www.instagram.com/p/C1a2B3c4D5e/' }), ProviderError);
  });

  it('rejects a non-Instagram URL at identify time', async () => {
    await assert.rejects(() => provider().identifyContent('https://youtu.be/aqz-KE-bpKQ'), UnsupportedUrlError);
  });
});
