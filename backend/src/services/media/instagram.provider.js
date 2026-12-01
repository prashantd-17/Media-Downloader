import { MediaProvider } from './provider.interface.js';
import { EngineJsonCache } from './engine-json-cache.js';
import { mapYtDlpFormats, parseSelector } from './format.service.js';
import {
  MediaUnavailableError,
  ProviderError,
  UnsupportedError,
  UnsupportedUrlError,
  ValidationError,
} from '../../utils/errors.js';
import { fetchJson as defaultFetchJson } from '../../utils/http-client.js';

const INSTAGRAM_HOSTS = ['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am'];
const SHORTCODE = /^[A-Za-z0-9_-]{5,32}$/;

/** Parses Instagram post / reel / TV / story URLs. Returns null for anything else. */
export function parseInstagramUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!INSTAGRAM_HOSTS.includes(host)) return null;

  const segments = url.pathname.split('/').filter(Boolean);
  const [type, code] = segments;
  const kindByType = { p: 'post', reel: 'reel', reels: 'reel', tv: 'post', stories: 'story' };
  const kind = kindByType[type];
  if (!kind) return null;
  if (!code || !SHORTCODE.test(code)) return null;
  if (kind === 'story' && segments.length < 3) return null;

  const canonicalPath = kind === 'story'
    ? `/${segments[0]}/${segments[1]}/${segments[2]}/`
    : `/${segments[0]}/${code}/`;

  // /stories/<user>/<storyId>/ — the story id is the third segment, not the username.
  const contentId = kind === 'story' ? segments[2] : code;
  return { contentId, kind, canonicalUrl: `https://www.instagram.com${canonicalPath}` };
}

/**
 * Instagram adapter.
 *
 * Public posts and reels are resolved through the operator-installed media engine (`yt-dlp`),
 * exactly like YouTube. Two things this adapter will *not* do:
 *   - authenticate, use cookies or scrape private endpoints to reach content behind a login,
 *   - report a video as available when the source only exposes an image or an audio track.
 *
 * The original pipeline produced "MP4 with audio only" for Instagram because the chosen format was
 * an audio stream and the merge mapped `1:a:0` from it. Here every video entry carries the exact
 * video *and* audio selectors it needs, and the processing stage refuses to continue when the
 * downloaded video stream has no video (see `SOURCE_NO_VIDEO`).
 */
export class InstagramProvider extends MediaProvider {
  platform = 'instagram';
  displayName = 'Instagram';
  hosts = INSTAGRAM_HOSTS;

  // Same dump backs metadata and stream listing; share it and remember failures briefly.
  #cache = new EngineJsonCache({ ttlMs: 60_000, failureTtlMs: 15_000 });

  constructor({ config, logger, ytdlp = null, fetchJson = defaultFetchJson, encoders = null }) {
    super();
    this.config = config;
    this.logger = logger;
    this.ytdlp = ytdlp;
    this.fetchJson = fetchJson;
    this.encoders = encoders;
  }

  validateUrl(url) {
    const parsed = parseInstagramUrl(url);
    if (!parsed) {
      return { valid: false, reason: 'Expected an Instagram post (/p/), reel (/reel/) or story URL.' };
    }
    return { valid: true };
  }

  async identifyContent(url) {
    const parsed = parseInstagramUrl(url);
    if (!parsed) throw new UnsupportedUrlError('That is not a recognizable Instagram URL.', { platform: 'instagram' });
    return {
      platform: this.platform,
      contentId: parsed.contentId,
      kind: /** @type {any} */ (parsed.kind),
      canonicalUrl: parsed.canonicalUrl,
    };
  }

  async #engine() {
    if (!this.ytdlp) return { available: false, enabled: false, reason: 'Media engine not configured' };
    return this.ytdlp.status();
  }

  async #engineJson(content, { signal } = {}) {
    return this.#cache.get(
      `ig:${content.contentId}`,
      () => this.ytdlp.dumpJson(content.canonicalUrl, {
        signal,
        context: { platform: this.platform, contentId: content.contentId },
      }),
      { signal },
    );
  }

  /** Carousels return `entries`; the first entry with a video stream is the one we can process. */
  #primaryEntry(json) {
    if (!json) return null;
    if (Array.isArray(json.entries) && json.entries.length > 0) {
      return json.entries.find((entry) => Array.isArray(entry.formats) && entry.formats.some((format) => format.vcodec && format.vcodec !== 'none')) ?? json.entries[0];
    }
    return json;
  }

  async getMetadata(content, { signal } = {}) {
    const engine = await this.#engine();
    if (engine.available) {
      try {
        const entry = this.#primaryEntry(await this.#engineJson(content, { signal }));
        if (entry) {
          return {
            title: entry.title || entry.description?.slice(0, 120) || 'Instagram media',
            author: entry.uploader ?? entry.channel ?? entry.creator ?? null,
            durationSec: Number.isFinite(entry.duration) ? entry.duration : null,
            thumbnailUrl: entry.thumbnail ?? null,
            description: entry.description ?? null,
            publishedAt: entry.timestamp ? new Date(entry.timestamp * 1000).toISOString() : null,
            metadataSource: 'instagram-engine',
          };
        }
      } catch (error) {
        this.logger?.warn?.('instagram metadata via engine failed', { message: error.message });
        if (error?.code === 'VIDEO_UNAVAILABLE') throw error;
      }
    }

    const token = this.config.INSTAGRAM_OEMBED_TOKEN;
    if (!token) {
      throw new UnsupportedError(
        'This Instagram link could not be read. Public posts need the media engine enabled on this server.',
        { platform: this.platform, requirement: engine.enabled ? 'ENGINE_UNAVAILABLE' : 'ENABLE_YTDLP' },
      );
    }

    const params = new URLSearchParams({ url: content.canonicalUrl, access_token: token });
    const { json } = await this.fetchJson(`https://graph.facebook.com/v19.0/instagram_oembed?${params.toString()}`, {
      allowedHosts: ['graph.facebook.com'],
      signal,
      timeoutMs: 12_000,
    });
    if (json?.error) {
      throw new ProviderError(`Instagram could not describe this post: ${json.error.message ?? 'unknown error'}`, {
        code: 'PROVIDER_REJECTED',
        retryable: false,
      });
    }
    if (!json?.title && !json?.author_name) {
      throw new ProviderError('Instagram returned no usable metadata for this post.', {
        code: 'PROVIDER_MALFORMED_RESPONSE',
        retryable: false,
      });
    }
    return {
      title: json.title || json.author_name || 'Instagram media',
      author: json.author_name ?? null,
      durationSec: null,
      thumbnailUrl: json.thumbnail_url ?? null,
      description: null,
      publishedAt: null,
      metadataSource: 'instagram-oembed',
    };
  }

  async getAvailableFormats(content, { signal } = {}) {
    const engine = await this.#engine();
    if (!engine.available) {
      return {
        videoFormats: [],
        audioFormats: [],
        limitations: [
          engine.enabled
            ? 'Instagram downloads need the media engine, which is not running on this server right now.'
            : 'Instagram downloads are switched off on this server.',
        ],
      };
    }

    let json;
    try {
      json = await this.#engineJson(content, { signal });
    } catch (error) {
      this.logger?.warn?.('instagram stream discovery failed', {
        contentId: content.contentId,
        code: error?.code ?? null,
        message: error.message,
        retryable: error?.retryable ?? null,
        diagnostics: error?.diagnostics ?? null,
      });
      return {
        videoFormats: [],
        audioFormats: [],
        limitations: [error.message],
        discoveryFailed: true,
        category: error?.category ?? error?.code ?? 'EXTRACTION_FAILED',
        retryable: error?.retryable ?? false,
        retryAfterSec: error?.retryAfterSec ?? null,
      };
    }

    const entry = this.#primaryEntry(json);
    if (!entry) {
      return { videoFormats: [], audioFormats: [], limitations: ['This Instagram post does not contain any media.'] };
    }
    if (json?.has_drm || entry?.has_drm) {
      return { videoFormats: [], audioFormats: [], limitations: ['This content is protected and cannot be processed.'] };
    }

    const mapped = mapYtDlpFormats(entry.formats ?? [], {
      maxFileSizeBytes: this.config.MAX_FILE_SIZE_BYTES,
      audioOutputs: this.config.AUDIO_OUTPUT_FORMATS,
      availableEncoders: this.encoders ? this.encoders() : null,
      idPrefix: 'ig',
    });

    if (mapped.videoFormats.length === 0 && mapped.audioFormats.length === 0) {
      mapped.limitations.push('This post contains images only — there is no video to download.');
    } else if (Array.isArray(json.entries) && json.entries.length > 1) {
      mapped.limitations.push('This is a carousel; the first video in the post is the one that can be downloaded.');
    }
    return mapped;
  }

  async getAuthorizedMediaSource(content, format) {
    const engine = await this.#engine();
    if (!engine.available) {
      throw new MediaUnavailableError('Instagram downloads are not available on this server right now.', {
        platform: this.platform,
        engineEnabled: engine.enabled,
        reason: engine.reason,
      });
    }
    if (!format?.id?.startsWith('ig:')) {
      throw new ValidationError('The selected format does not belong to the Instagram provider.', { field: 'formatId' });
    }
    const parsed = parseSelector(format.id.slice(3));
    if (!format.downloadable) {
      throw new UnsupportedError('That format cannot be produced on this server.', {
        formatId: format.id,
        notes: format.notes,
      });
    }

    const streams = [];
    if (format.kind === 'audio') {
      streams.push({ kind: 'audio', selector: parsed.videoSelector, bytes: format.fileSizeBytes ?? null });
    } else {
      const videoSelector = format.streams?.video ?? parsed.videoSelector;
      const audioSelector = format.streams?.audio ?? (parsed.merged ? parsed.audioSelector : null);
      if (!videoSelector) {
        throw new UnsupportedError('This selection has no video stream.', { formatId: format.id });
      }
      streams.push({ kind: 'video', selector: videoSelector, bytes: null });
      if (audioSelector) streams.push({ kind: 'audio', selector: audioSelector, bytes: null });
    }

    return {
      transport: 'ytdlp',
      url: content.canonicalUrl,
      container: format.container,
      hasAudio: format.hasAudio,
      requiresMux: Boolean(format.requiresMux),
      audioOutput: format.audioOutput ?? null,
      streams,
      ytdlp: { url: content.canonicalUrl, selector: parsed.videoSelector },
      allowedHosts: ['*.cdninstagram.com', '*.fbcdn.net', '*.instagram.com'],
    };
  }

  getProviderCapabilities() {
    const engineAvailable = this.ytdlp?.cachedStatus?.available === true;
    const engineEnabled = this.ytdlp?.enabled === true;
    const hasToken = Boolean(this.config.INSTAGRAM_OEMBED_TOKEN);
    const limitations = [];

    if (!engineAvailable) {
      limitations.push(
        engineEnabled
          ? 'Instagram downloads are temporarily unavailable because the media engine did not start.'
          : 'Instagram downloads need the media engine enabled on this server.',
      );
    }
    if (!hasToken && !engineAvailable) {
      limitations.push('Public post details also need the media engine; no metadata source is configured.');
    }
    limitations.push('Private, login-only and story content is never accessed. Only public posts and reels can be processed.');
    limitations.push('Process only media you own or have permission to download.');

    return {
      platform: this.platform,
      displayName: this.displayName,
      enabled: true,
      requiresEngine: true,
      metadata: engineAvailable || hasToken,
      metadataSource: engineAvailable ? 'instagram-engine' : hasToken ? 'instagram-oembed' : 'none',
      formatDiscovery: engineAvailable,
      download: engineAvailable,
      audioOnly: engineAvailable,
      merge: engineAvailable,
      limitations,
    };
  }
}
