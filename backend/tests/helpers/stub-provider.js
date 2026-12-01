import { MediaProvider } from '../../src/services/media/provider.interface.js';
import { ProviderError, UnsupportedError, UnsupportedUrlError } from '../../src/utils/errors.js';

/**
 * Test-only provider for the host `media.test`. It lets integration tests drive every branch of
 * the pipeline (single-file, split video+audio, audio-only, broken media, metadata failures)
 * against a local HTTP origin, with no dependency on any third-party platform.
 */
export class StubProvider extends MediaProvider {
  platform = 'stub';
  displayName = 'Stub';
  hosts = ['media.test'];

  constructor({ origin, logger, behavior = {} }) {
    super();
    this.origin = origin;
    this.logger = logger;
    this.behavior = behavior;
  }

  getProviderCapabilities() {
    return {
      platform: this.platform,
      displayName: this.displayName,
      enabled: true,
      metadata: true,
      metadataSource: 'stub',
      formatDiscovery: true,
      download: true,
      audioOnly: true,
      merge: true,
      limitations: this.behavior.limitations ?? ['Test provider.'],
    };
  }

  validateUrl(url) {
    if (!String(url).startsWith('https://media.test/')) {
      return { valid: false, reason: 'Expected https://media.test/<item>' };
    }
    return { valid: true };
  }

  async identifyContent(url) {
    if (!this.validateUrl(url).valid) throw new UnsupportedUrlError('Not a stub URL.');
    const item = new URL(url).pathname.replace('/', '');
    if (!item) throw new UnsupportedUrlError('Missing item id.');
    return { platform: this.platform, contentId: item, kind: 'video', canonicalUrl: `https://media.test/${item}` };
  }

  async getMetadata(content) {
    if (this.behavior.metadataFails) {
      throw new ProviderError('Stub metadata failure', { code: 'PROVIDER_MALFORMED_RESPONSE', retryable: false });
    }
    if (this.behavior.missingMetadata) {
      return { title: null, author: null, durationSec: null, thumbnailUrl: null, description: null, publishedAt: null, metadataSource: 'stub-empty' };
    }
    return {
      title: this.behavior.title ?? 'Stub fixture',
      author: 'Stub Author',
      durationSec: this.behavior.duration ?? 2,
      thumbnailUrl: null,
      description: null,
      publishedAt: null,
      metadataSource: 'stub',
    };
  }

  async getAvailableFormats(content) {
    if (this.behavior.noFormats) {
      return { videoFormats: [], audioFormats: [], limitations: ['Stub exposes no formats.'] };
    }
    if (this.behavior.missingAudio) {
      // A video-only item: MediaDock must report it as video-only, not claim audio.
      return {
        videoFormats: [this.#format({ id: `stub:${content.contentId}:video`, kind: 'video', container: 'mp4', hasAudio: false })],
        audioFormats: [],
        limitations: [],
      };
    }
    return {
      videoFormats: [this.#format({ id: `stub:${content.contentId}:merge`, kind: 'video+audio', container: 'mp4', hasAudio: true, requiresMux: true })],
      audioFormats: [this.#format({ id: `stub:${content.contentId}:audio`, kind: 'audio', container: 'm4a', hasAudio: true })],
      limitations: [],
    };
  }

  #format({ id, kind, container, hasAudio, requiresMux = false }) {
    return {
      id,
      kind,
      container,
      label: kind === 'audio' ? 'Audio · M4A · aac' : `Stub ${kind} · mp4 · h264`,
      resolution: kind === 'audio' ? { width: null, height: null, label: null } : { width: 480, height: 270, label: '270p' },
      videoCodec: kind === 'audio' ? null : 'h264',
      audioCodec: hasAudio ? 'aac' : null,
      fps: kind === 'audio' ? null : 25,
      bitrateKbps: 300,
      fileSizeBytes: 1000,
      fileSizeIsEstimate: false,
      hasAudio,
      downloadable: true,
      requiresMux,
      qualityRank: 270000,
      notes: [],
    };
  }

  async getAuthorizedMediaSource(content, format) {
    // A plain (non-AppError) throw, to prove the pipeline keeps the original error and the stage.
    if (this.behavior.explode) throw new Error('stub exploded on purpose');
    const operation = format.id.split(':').at(-1);
    // Items whose id contains "broken" are served real bytes that are not media, so FFmpeg
    // itself must reject them (exercises the processing-failure path).
    if (content.contentId.includes('broken')) {
      return {
        transport: 'http',
        container: 'mp4',
        hasAudio: true,
        requiresMux: false,
        streams: [{ url: `${this.origin}/junk.mp4`, kind: 'video', container: 'mp4' }],
        allowedHosts: ['127.0.0.1', 'localhost'],
      };
    }
    const path = {
      merge: '/av.mp4',
      video: '/video.mp4',
      audio: '/av.mp4',
    }[operation];

    if (this.behavior.forbiddenSource) {
      throw new UnsupportedError('Stub refuses to expose a media source.', { reason: 'forbidden' });
    }

    if (this.behavior.slow) {
      return {
        transport: 'http',
        container: 'mp4',
        hasAudio: false,
        requiresMux: false,
        streams: [{ url: `${this.origin}/slow.mp4`, kind: 'video', container: 'mp4' }],
        allowedHosts: ['127.0.0.1', 'localhost'],
      };
    }

    // The Bug 2 reproduction: the provider claims a video stream (kind: 'video', MP4 container)
    // but the bytes it hands over are audio-only. The pipeline must refuse to promote them.
    if (this.behavior.audioOnlySource && operation !== 'audio') {
      return {
        transport: 'http',
        container: 'mp4',
        hasAudio: true,
        requiresMux: false,
        streams: [{ url: `${this.origin}/audio.m4a`, kind: 'video', container: 'mp4' }],
        allowedHosts: ['127.0.0.1', 'localhost'],
      };
    }

    const streams = operation === 'merge'
      ? [
        { url: `${this.origin}/video.mp4`, kind: 'video', container: 'mp4' },
        { url: `${this.origin}/audio.m4a`, kind: 'audio', container: 'm4a' },
      ]
      : [{ url: `${this.origin}${path}`, kind: operation === 'audio' ? 'audio' : 'video', container: operation === 'audio' ? 'mp4' : 'mp4' }];

    return {
      transport: 'http',
      container: format.container,
      hasAudio: format.hasAudio,
      requiresMux: operation === 'merge',
      streams,
      allowedHosts: ['127.0.0.1', 'localhost'],
    };
  }
}
