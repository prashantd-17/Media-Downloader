import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { YouTubeProvider, parseIso8601Duration, parseYouTubeUrl } from '../../src/services/media/youtube.provider.js';
import { loadConfig } from '../../src/config/env.js';
import { silentLogger } from '../../src/config/logger.js';
import { MediaUnavailableError, ProviderError, UnsupportedError, UnsupportedUrlError } from '../../src/utils/errors.js';

const config = loadConfig({ NODE_ENV: 'test', YOUTUBE_API_KEY: 'test-key', PORT: '8099' });

function fakeYtdlp({ available = true, json = null, failure = null, calls = null } = {}) {
  return {
    enabled: available,
    cachedStatus: { available, version: available ? '2026.01.01' : null, checked: true, reason: available ? null : 'not installed' },
    async status() {
      return this.cachedStatus;
    },
    async dumpJson() {
      if (calls) calls.count += 1;
      if (failure) throw failure;
      return json ?? {};
    },
    async download() {
      throw new Error('not used in these tests');
    },
  };
}

function provider({ ytdlp = fakeYtdlp(), fetchJson } = {}) {
  return new YouTubeProvider({ config, logger: silentLogger, ytdlp, fetchJson });
}

describe('parseYouTubeUrl', () => {
  const valid = [
    ['https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'video'],
    ['https://youtube.com/watch?v=aqz-KE-bpKQ&list=PL123', 'aqz-KE-bpKQ', 'video'],
    ['https://m.youtube.com/watch?v=aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'video'],
    ['https://youtu.be/aqz-KE-bpKQ?t=10', 'aqz-KE-bpKQ', 'video'],
    ['https://www.youtube.com/shorts/aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'short'],
    ['https://www.youtube.com/embed/aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'video'],
    ['https://www.youtube.com/live/aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'live'],
    ['https://music.youtube.com/watch?v=aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'video'],
    ['https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ', 'aqz-KE-bpKQ', 'video'],
  ];

  for (const [url, id, kind] of valid) {
    it(`parses ${url}`, () => {
      const parsed = parseYouTubeUrl(url);
      assert.equal(parsed.contentId, id);
      assert.equal(parsed.kind, kind);
      assert.equal(parsed.canonicalUrl, `https://www.youtube.com/watch?v=${id}`);
    });
  }

  it('rejects lookalike domains and malformed ids', () => {
    const invalid = [
      'https://youtube.com.evil.example/watch?v=aqz-KE-bpKQ',
      'https://notyoutube.com/watch?v=aqz-KE-bpKQ',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/channel/UC123',
      'https://www.youtube.com/',
      'not a url',
    ];
    for (const url of invalid) assert.equal(parseYouTubeUrl(url), null, url);
  });
});

describe('YouTubeProvider', () => {
  it('validates URLs using provider rules', () => {
    const instance = provider();
    assert.deepEqual(instance.validateUrl('https://youtu.be/aqz-KE-bpKQ'), { valid: true });
    const invalid = instance.validateUrl('https://vimeo.com/12345');
    assert.equal(invalid.valid, false);
    assert.match(invalid.reason, /YouTube/);
  });

  it('identifies content without network access', async () => {
    const content = await provider().identifyContent('https://youtu.be/aqz-KE-bpKQ');
    assert.equal(content.platform, 'youtube');
    assert.equal(content.contentId, 'aqz-KE-bpKQ');
  });

  it('throws UnsupportedUrlError for a non-YouTube URL', async () => {
    await assert.rejects(() => provider().identifyContent('https://vimeo.com/1'), UnsupportedUrlError);
  });

  it('reports metadata-only capability honestly when the engine is disabled', async () => {
    const engineOff = fakeYtdlp({ available: false });
    const instance = provider({ ytdlp: engineOff });
    const capabilities = instance.getProviderCapabilities();
    assert.equal(capabilities.metadata, true);
    assert.equal(capabilities.download, false);
    assert.equal(capabilities.formatDiscovery, false);
    assert.ok(capabilities.limitations.some((note) => /yt-dlp|engine/i.test(note)));
    assert.ok(capabilities.limitations.some((note) => /DRM/i.test(note)));

    const formats = await instance.getAvailableFormats({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
    assert.deepEqual(formats.videoFormats, []);
    assert.deepEqual(formats.audioFormats, []);
    assert.ok(formats.limitations.length > 0);
  });

  it('refuses to hand out a media source when the engine is unavailable', async () => {
    const instance = provider({ ytdlp: fakeYtdlp({ available: false }) });
    await assert.rejects(
      () => instance.getAuthorizedMediaSource({ canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' }, { id: 'yt:137', downloadable: true }),
      MediaUnavailableError,
    );
  });

  it('rejects a format id from another provider', async () => {
    const instance = provider();
    await assert.rejects(
      () => instance.getAuthorizedMediaSource({ canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' }, { id: 'fx:abc:copy' }),
      /does not belong/,
    );
  });

  it('maps engine formats into an honest catalogue and a valid source descriptor', async () => {
    const instance = provider({
      ytdlp: fakeYtdlp({
        json: {
          title: 'Example',
          duration: 120,
          formats: [
            { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, width: 1920, filesize: 1000, url: 'https://rr1---sn.googlevideo.com/x' },
            { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, url: 'https://rr1---sn.googlevideo.com/y' },
          ],
        },
      }),
    });
    const content = { contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' };
    const formats = await instance.getAvailableFormats(content);
    assert.equal(formats.videoFormats.length, 1);
    assert.equal(formats.videoFormats[0].resolution.label, '1080p');
    assert.deepEqual(formats.audioFormats.map((entry) => entry.container), ['m4a', 'mp3']);

    const source = await instance.getAuthorizedMediaSource(content, formats.videoFormats[0]);
    assert.equal(source.transport, 'ytdlp');
    // Streams are downloaded separately so MediaDock can pick the container from the real codecs.
    assert.deepEqual(source.streams, [
      { kind: 'video', selector: '137', bytes: null },
      { kind: 'audio', selector: '140', bytes: null },
    ]);
    assert.equal(source.container, 'mp4');
    assert.equal(source.hasAudio, true);
    assert.ok(source.allowedHosts.includes('*.googlevideo.com'));
  });

  it('runs the engine once per inspection even when the dump fails', async () => {
    const calls = { count: 0 };
    const failure = new ProviderError('The media engine could not complete this request.', { code: 'PROVIDER_FAILURE' });
    // No HTTP metadata source available: the engine is the only path, and it fails.
    const offline = async () => {
      throw new Error('offline');
    };
    const instance = provider({ ytdlp: fakeYtdlp({ failure, calls }), fetchJson: offline });
    const content = { contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' };

    // This is the real request shape: metadata (duration enrichment) then format discovery.
    await assert.rejects(() => instance.getMetadata(content), (error) => error.code === 'PROVIDER_FAILURE');
    const formats = await instance.getAvailableFormats(content);

    assert.equal(calls.count, 1, 'a failing dump must not be executed twice for one inspection');
    assert.equal(formats.videoFormats.length, 0);
    assert.ok(formats.limitations.some((note) => /could not complete/.test(note)));
    // The failure is also flagged machine-readably, so it is never cached as a successful catalogue.
    assert.equal(formats.discoveryFailed, true);
  });

  it('surfaces a stream discovery failure as a limitation, not a crash', async () => {
    const instance = provider({ ytdlp: fakeYtdlp({ failure: new ProviderError('engine exploded') }) });
    const formats = await instance.getAvailableFormats({ contentId: 'x', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
    assert.equal(formats.videoFormats.length, 0);
    assert.ok(formats.limitations.some((note) => /engine exploded/.test(note)));
  });

  it('reports DRM content as unsupported', async () => {
    const instance = provider({ ytdlp: fakeYtdlp({ json: { has_drm: true, formats: [] } }) });
    const formats = await instance.getAvailableFormats({ contentId: 'x', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
    assert.equal(formats.videoFormats.length, 0);
    assert.ok(formats.limitations.some((note) => /DRM/.test(note)));
  });

  describe('metadata', () => {
    it('uses the official Data API when a key is configured', async () => {
      const calls = [];
      const instance = provider({
        ytdlp: fakeYtdlp({ available: false }),
        fetchJson: async (url) => {
          calls.push(url);
          return {
            json: {
              items: [{
                snippet: { title: 'Data API title', channelTitle: 'Channel', publishedAt: '2024-01-01T00:00:00Z', thumbnails: { high: { url: 'https://i.ytimg.com/vi/x/hq.jpg' } } },
                contentDetails: { duration: 'PT2M3S' },
                status: { embeddable: true },
              }],
            },
          };
        },
      });
      const metadata = await instance.getMetadata({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
      assert.equal(metadata.title, 'Data API title');
      assert.equal(metadata.durationSec, 123);
      assert.equal(metadata.metadataSource, 'youtube-data-api-v3');
      assert.ok(calls[0].startsWith('https://www.googleapis.com/youtube/v3/videos'));
      assert.ok(calls[0].includes('key=test-key'));
    });

    it('falls back to oEmbed when the Data API fails', async () => {
      const instance = provider({
        ytdlp: fakeYtdlp({ available: false }),
        fetchJson: async (url) => {
          if (url.includes('googleapis')) throw new ProviderError('quota exceeded');
          return { json: { title: 'oEmbed title', author_name: 'Author', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' } };
        },
      });
      const metadata = await instance.getMetadata({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
      assert.equal(metadata.title, 'oEmbed title');
      assert.equal(metadata.durationSec, null, 'duration must never be invented');
      assert.equal(metadata.metadataSource, 'youtube-oembed');
    });

    it('treats a malformed oEmbed payload as a provider error', async () => {
      const instance = provider({ ytdlp: fakeYtdlp({ available: false }), fetchJson: async () => ({ json: { nope: true } }) });
      await assert.rejects(
        () => instance.getMetadata({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' }),
        ProviderError,
      );
    });

    it('falls back to the engine metadata when every authorized HTTP source fails', async () => {
      const instance = provider({
        ytdlp: fakeYtdlp({ json: { title: 'Engine title', uploader: 'Uploader', duration: 90 } }),
        fetchJson: async () => {
          throw new ProviderError('network down');
        },
      });
      const metadata = await instance.getMetadata({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' });
      assert.equal(metadata.title, 'Engine title');
      assert.equal(metadata.durationSec, 90);
      assert.equal(metadata.metadataSource, 'yt-dlp-engine');
    });

    it('fails with a provider error when nothing can produce metadata', async () => {
      const instance = provider({
        ytdlp: fakeYtdlp({ available: false }),
        fetchJson: async () => {
          throw new ProviderError('network down');
        },
      });
      await assert.rejects(
        () => instance.getMetadata({ contentId: 'aqz-KE-bpKQ', canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' }),
        ProviderError,
      );
    });
  });

  it('does not pretend to support downloads when the format list is empty (UnsupportedError)', async () => {
    const instance = provider();
    await assert.rejects(
      () =>
        instance.getAuthorizedMediaSource(
          { canonicalUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
          { id: 'yt:137', downloadable: false, notes: ['Exceeds limit'] },
        ),
      UnsupportedError,
    );
  });
});

describe('parseIso8601Duration', () => {
  it('parses ISO 8601 durations', () => {
    assert.equal(parseIso8601Duration('PT1H2M3S'), 3723);
    assert.equal(parseIso8601Duration('PT45S'), 45);
    assert.equal(parseIso8601Duration('P1DT1S'), 86401);
    assert.equal(parseIso8601Duration('PT0S'), null);
    assert.equal(parseIso8601Duration('nonsense'), null);
    assert.equal(parseIso8601Duration(null), null);
  });
});
