import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InstagramProvider, parseInstagramUrl } from '../../src/services/media/instagram.provider.js';
import { loadConfig } from '../../src/config/env.js';
import { silentLogger } from '../../src/config/logger.js';
import { MediaUnavailableError, ProviderError, UnsupportedError, UnsupportedUrlError } from '../../src/utils/errors.js';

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
  const reel = { contentId: 'C1a2B3c4D5e', canonicalUrl: 'https://www.instagram.com/reel/C1a2B3c4D5e/' };
  const engineJson = {
    title: 'A reel',
    uploader: 'someone',
    duration: 12.5,
    thumbnail: 'https://cdninstagram.com/thumb.jpg',
    formats: [
      { format_id: 'h264-1080', ext: 'mp4', vcodec: 'avc1.4d401f', acodec: 'none', width: 1080, height: 1920, fps: 30, url: 'https://scontent.cdninstagram.com/v' },
      { format_id: 'audio-0', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, url: 'https://scontent.cdninstagram.com/a' },
    ],
  };

  function fakeEngine({ available = true, json = engineJson, failure = null } = {}) {
    return {
      enabled: available,
      cachedStatus: { available, enabled: available, reason: available ? null : 'not found' },
      status: async () => ({ available, enabled: available, reason: available ? null : 'not found' }),
      dumpJson: async () => {
        if (failure) throw failure;
        return json;
      },
    };
  }

  function withEngine(options = {}) {
    const config = loadConfig({ ...baseConfig, ...(options.token ? { INSTAGRAM_OEMBED_TOKEN: options.token } : {}) });
    return new InstagramProvider({
      config,
      logger: silentLogger,
      ytdlp: options.engine === null ? null : options.engine ?? fakeEngine(),
      fetchJson: options.fetchJson,
    });
  }

  it('reports downloads as unavailable when the media engine is switched off — without pretending otherwise', async () => {
    const instance = withEngine({ engine: fakeEngine({ available: false }) });
    const capabilities = instance.getProviderCapabilities();
    assert.equal(capabilities.download, false);
    assert.equal(capabilities.formatDiscovery, false);
    assert.equal(capabilities.audioOnly, false);
    assert.ok(capabilities.limitations.some((note) => /media engine/i.test(note)));

    const formats = await instance.getAvailableFormats(reel);
    assert.deepEqual(formats.videoFormats, []);
    assert.deepEqual(formats.audioFormats, []);
    assert.ok(formats.limitations.length > 0);

    await assert.rejects(() => instance.getAuthorizedMediaSource(reel, { id: 'ig:1' }), MediaUnavailableError);
  });

  it('never claims metadata without an engine or a token', async () => {
    const instance = withEngine({ engine: null });
    assert.equal(instance.getProviderCapabilities().metadata, false);
    await assert.rejects(() => instance.getMetadata(reel), UnsupportedError);
  });

  it('offers a video containing both streams when the engine exposes them separately', async () => {
    const instance = withEngine();
    const formats = await instance.getAvailableFormats(reel);
    assert.equal(formats.videoFormats.length, 1);
    const entry = formats.videoFormats[0];
    assert.equal(entry.kind, 'video+audio');
    assert.equal(entry.container, 'mp4');
    assert.equal(entry.requiresMux, true);
    assert.deepEqual(entry.streams, { video: 'h264-1080', audio: 'audio-0' });

    const source = await instance.getAuthorizedMediaSource(reel, entry);
    assert.equal(source.transport, 'ytdlp');
    assert.deepEqual(source.streams.map((stream) => stream.kind), ['video', 'audio']);
    assert.deepEqual(source.streams.map((stream) => stream.selector), ['h264-1080', 'audio-0']);
  });

  it('reports an image-only post as having nothing to download', async () => {
    const instance = withEngine({
      engine: fakeEngine({ json: { title: 'photo', formats: [{ format_id: 'img', ext: 'jpg', vcodec: 'none', acodec: 'none', url: 'https://x' }] } }),
    });
    const formats = await instance.getAvailableFormats(reel);
    assert.equal(formats.videoFormats.length, 0);
    assert.equal(formats.audioFormats.length, 0);
    assert.ok(formats.limitations.some((note) => /images only/i.test(note)));
  });

  it('uses the first video of a carousel and says so', async () => {
    const instance = withEngine({
      engine: fakeEngine({
        json: {
          entries: [
            { title: 'photo', formats: [{ format_id: 'img', ext: 'jpg', vcodec: 'none', acodec: 'none', url: 'https://x' }] },
            { title: 'clip', formats: engineJson.formats },
          ],
        },
      }),
    });
    const formats = await instance.getAvailableFormats({ ...reel, contentId: 'carousel1' });
    assert.equal(formats.videoFormats.length, 1);
    assert.ok(formats.limitations.some((note) => /carousel/i.test(note)));
  });

  it('surfaces engine failures as limitations instead of crashing', async () => {
    const instance = withEngine({ engine: fakeEngine({ failure: new ProviderError('post is private') }) });
    const formats = await instance.getAvailableFormats({ ...reel, contentId: 'private1' });
    assert.equal(formats.videoFormats.length, 0);
    assert.ok(formats.limitations.some((note) => /private/i.test(note)));
  });

  it('describes metadata from the engine without inventing fields', async () => {
    const metadata = await withEngine().getMetadata(reel);
    assert.equal(metadata.title, 'A reel');
    assert.equal(metadata.author, 'someone');
    assert.equal(metadata.durationSec, 12.5);
    assert.equal(metadata.metadataSource, 'instagram-engine');
  });

  it('accepts a format id only from its own provider', async () => {
    const instance = withEngine();
    await assert.rejects(() => instance.getAuthorizedMediaSource(reel, { id: 'yt:137' }), /does not belong/);
  });

  it('uses the official oEmbed API as a metadata fallback when a token is configured', async () => {
    const calls = [];
    const instance = withEngine({
      engine: fakeEngine({ available: false }),
      token: 'secret-token',
      fetchJson: async (url) => {
        calls.push(url);
        return { json: { title: 'A reel', author_name: 'someone', thumbnail_url: 'https://cdn.example/thumb.jpg' } };
      },
    });
    const metadata = await instance.getMetadata(reel);
    assert.equal(metadata.title, 'A reel');
    assert.equal(metadata.durationSec, null, 'duration must not be guessed');
    assert.equal(metadata.metadataSource, 'instagram-oembed');
    assert.ok(calls[0].startsWith('https://graph.facebook.com/'));
  });

  it('maps an oEmbed error payload to a provider error', async () => {
    const instance = withEngine({ token: 't', engine: fakeEngine({ available: false }), fetchJson: async () => ({ json: { error: { message: 'Invalid token' } } }) });
    await assert.rejects(() => instance.getMetadata(reel), ProviderError);
  });

  it('maps an empty oEmbed payload to a provider error', async () => {
    const instance = withEngine({ token: 't', engine: fakeEngine({ available: false }), fetchJson: async () => ({ json: {} }) });
    await assert.rejects(() => instance.getMetadata(reel), ProviderError);
  });

  it('rejects a non-Instagram URL at identify time', async () => {
    await assert.rejects(() => withEngine().identifyContent('https://youtu.be/aqz-KE-bpKQ'), UnsupportedUrlError);
  });
});
