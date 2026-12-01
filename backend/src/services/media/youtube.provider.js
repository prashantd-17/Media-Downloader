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

const YOUTUBE_HOSTS = [
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
];

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const OEMBED_ENDPOINT = 'https://www.youtube.com/oembed';
const DATA_API_ENDPOINT = 'https://www.googleapis.com/youtube/v3/videos';

/**
 * Parses any supported YouTube URL form into a canonical identity.
 * Exported for unit tests; never throws for non-YouTube input (returns null).
 */
export function parseYouTubeUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!YOUTUBE_HOSTS.includes(host)) return null;

  const path = url.pathname.replace(/\/+$/, '');
  let id = null;
  let kind = 'video';

  if (host === 'youtu.be') {
    id = path.split('/')[1] ?? null;
  } else if (path === '/watch') {
    id = url.searchParams.get('v');
  } else {
    const match = path.match(/^\/(shorts|embed|live|v|e)\/([A-Za-z0-9_-]{11})/);
    if (match) {
      id = match[2];
      if (match[1] === 'shorts') kind = 'short';
      if (match[1] === 'live') kind = 'live';
      if (match[1] === 'embed') kind = 'video';
    }
  }

  if (!id || !VIDEO_ID.test(id)) return null;
  return {
    contentId: id,
    kind,
    canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
    thumbnailFallback: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

/**
 * YouTube adapter.
 *
 * Metadata comes exclusively from authorized integrations:
 *   1. YouTube Data API v3 (official, requires an API key) — authoritative duration/title.
 *   2. YouTube oEmbed (official, public, no key) — title/author/thumbnail only.
 * Stream discovery is delegated to the operator-provided `yt-dlp` engine. Without it the
 * provider reports *metadata-only* capability instead of inventing formats.
 */
export class YouTubeProvider extends MediaProvider {
  platform = 'youtube';
  displayName = 'YouTube';
  hosts = YOUTUBE_HOSTS;

  // Metadata and format discovery both need the same engine dump: share it (and remember a
  // failure briefly) so one inspection never runs yt-dlp twice for the same video.
  #cache = new EngineJsonCache({ ttlMs: 60_000, failureTtlMs: 15_000 });

  constructor({ config, logger, ytdlp, fetchJson = defaultFetchJson, encoders = null }) {
    super();
    this.config = config;
    this.logger = logger;
    this.ytdlp = ytdlp;
    // Function returning the encoder names this FFmpeg build supports (nulls out impossible outputs).
    this.encoders = encoders;
    // Injected so metadata paths (Data API / oEmbed) are unit-testable without network access.
    this.fetchJson = fetchJson;
  }

  validateUrl(url) {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) {
      return { valid: false, reason: 'Expected a YouTube watch, short, live or youtu.be URL with an 11-character video id.' };
    }
    return { valid: true };
  }

  async identifyContent(url) {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) throw new UnsupportedUrlError('That is not a recognizable YouTube URL.', { platform: 'youtube' });
    return {
      platform: this.platform,
      contentId: parsed.contentId,
      kind: /** @type {any} */ (parsed.kind),
      canonicalUrl: parsed.canonicalUrl,
    };
  }

  async #engineJson(content, { signal } = {}) {
    return this.#cache.get(
      `engine:${content.contentId}`,
      () => this.ytdlp.dumpJson(content.canonicalUrl, {
        signal,
        // Correlation for diagnostics: every engine log line can name the media it was working on.
        context: { platform: this.platform, contentId: content.contentId },
      }),
      { signal },
    );
  }

  async #dataApi(content, { signal } = {}) {
    const key = this.config.YOUTUBE_API_KEY;
    if (!key) return null;
    const params = new URLSearchParams({
      part: 'snippet,contentDetails,status',
      id: content.contentId,
      key,
    });
    const { json } = await this.fetchJson(`${DATA_API_ENDPOINT}?${params.toString()}`, {
      allowedHosts: ['www.googleapis.com'],
      signal,
    });
    const item = json?.items?.[0];
    if (!item) return null;
    if (item.status?.embeddable === false) {
      this.logger?.info?.('youtube item is not embeddable', { contentId: content.contentId });
    }
    return {
      title: item.snippet?.title ?? null,
      author: item.snippet?.channelTitle ?? null,
      description: item.snippet?.description ?? null,
      publishedAt: item.snippet?.publishedAt ?? null,
      thumbnailUrl:
        item.snippet?.thumbnails?.maxres?.url ??
        item.snippet?.thumbnails?.high?.url ??
        item.snippet?.thumbnails?.medium?.url ??
        null,
      durationSec: parseIso8601Duration(item.contentDetails?.duration),
      source: 'youtube-data-api-v3',
    };
  }

  async #oEmbed(content, { signal } = {}) {
    const params = new URLSearchParams({ url: content.canonicalUrl, format: 'json' });
    const { json } = await this.fetchJson(`${OEMBED_ENDPOINT}?${params.toString()}`, {
      allowedHosts: ['www.youtube.com'],
      signal,
      timeoutMs: 10_000,
    });
    if (!json?.title) {
      throw new ProviderError('YouTube oEmbed returned no metadata for this video.', {
        code: 'PROVIDER_MALFORMED_RESPONSE',
        retryable: false,
      });
    }
    return {
      title: json.title,
      author: json.author_name ?? null,
      description: null,
      publishedAt: null,
      thumbnailUrl: json.thumbnail_url ?? `https://i.ytimg.com/vi/${content.contentId}/hqdefault.jpg`,
      durationSec: null,
      source: 'youtube-oembed',
    };
  }

  async getMetadata(content, { signal } = {}) {
    const engine = await this.ytdlp.status();
    let primary = null;
    const errors = [];

    if (this.config.YOUTUBE_API_KEY) {
      try {
        primary = await this.#dataApi(content, { signal });
      } catch (error) {
        errors.push({ source: 'youtube-data-api-v3', message: error.message });
      }
    }
    if (!primary) {
      try {
        primary = await this.#oEmbed(content, { signal });
      } catch (error) {
        errors.push({ source: 'youtube-oembed', message: error.message });
      }
    }

    if (!primary) {
      // Last resort: the engine already holds authoritative metadata.
      if (engine.available) {
        const json = await this.#engineJson(content, { signal });
        return {
          title: json.title ?? 'Untitled',
          author: json.uploader ?? json.channel ?? null,
          durationSec: Number.isFinite(json.duration) ? json.duration : null,
          thumbnailUrl: json.thumbnail ?? null,
          description: json.description ?? null,
          publishedAt: json.upload_date ? formatYtDate(json.upload_date) : null,
          metadataSource: 'yt-dlp-engine',
        };
      }
      throw new ProviderError('YouTube metadata could not be retrieved by any authorized source.', {
        code: 'VIDEO_UNAVAILABLE',
        details: { attempts: errors },
        retryable: true,
      });
    }

    // Duration is only available from the Data API or the engine — never guessed.
    if (primary.durationSec == null && engine.available) {
      try {
        const json = await this.#engineJson(content, { signal });
        if (Number.isFinite(json.duration)) primary.durationSec = json.duration;
      } catch (error) {
        // Logged, not swallowed: this is the exact point where a real production failure used to
        // disappear (a debug line nobody sees) and turn into an unexplained empty catalogue.
        this.logger?.warn?.('youtube duration enrichment via engine failed', {
          contentId: content.contentId,
          code: error?.code ?? null,
          message: error.message,
          retryable: error?.retryable ?? null,
          diagnostics: error?.diagnostics ?? null,
        });
      }
    }

    return {
      title: primary.title ?? 'Untitled',
      author: primary.author ?? null,
      durationSec: primary.durationSec ?? null,
      thumbnailUrl: primary.thumbnailUrl ?? null,
      description: primary.description ?? null,
      publishedAt: primary.publishedAt ?? null,
      metadataSource: primary.source,
    };
  }

  async getAvailableFormats(content, { signal } = {}) {
    const engine = await this.ytdlp.status();
    if (!engine.available) {
      return {
        videoFormats: [],
        audioFormats: [],
        limitations: [
          engine.enabled
            ? `Stream discovery is unavailable: the media engine could not start (${engine.reason ?? 'unknown reason'}).`
            : 'Stream discovery is disabled on this deployment (ENABLE_YTDLP=false). Metadata is available, but no downloadable formats can be listed.',
          'Video and audio streams are only listed when the platform tooling on this server can actually resolve them. MediaDock never invents resolutions or download links.',
        ],
      };
    }

    let json;
    try {
      json = await this.#engineJson(content, { signal });
    } catch (error) {
      this.logger?.warn?.('youtube stream discovery failed', {
        contentId: content.contentId,
        code: error?.code ?? null,
        message: error.message,
        retryable: error?.retryable ?? null,
        diagnostics: error?.diagnostics ?? null,
      });
      // Never cached (see InspectionCache.isCacheable) and never dressed up as a successful
      // discovery: the category travels with the limitation so the UI can be specific.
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

    if (json?.has_drm) {
      return {
        videoFormats: [],
        audioFormats: [],
        limitations: ['This content is DRM-protected. MediaDock does not bypass DRM and cannot process it.'],
      };
    }
    if (json?.is_live) {
      return {
        videoFormats: [],
        audioFormats: [],
        limitations: ['This is an active live stream. Only completed broadcasts can be processed.'],
      };
    }

    const mapped = mapYtDlpFormats(json.formats ?? [], {
      maxFileSizeBytes: this.config.MAX_FILE_SIZE_BYTES,
      audioOutputs: this.config.AUDIO_OUTPUT_FORMATS,
      availableEncoders: this.encoders ? this.encoders() : null,
      idPrefix: 'yt',
    });
    if (mapped.videoFormats.length === 0 && mapped.audioFormats.length === 0) {
      mapped.limitations.push('The platform did not expose any downloadable streams for this item.');
    }
    return mapped;
  }

  /**
   * Resolves a chosen catalogue entry into the exact streams to download.
   *
   * MediaDock downloads the video and audio streams separately and merges them itself, so the
   * resulting container is decided by `media-plan` from the real codecs rather than by yt-dlp's
   * default merge behaviour (which put Opus into MP4 and failed).
   */
  async getAuthorizedMediaSource(content, format) {
    const engine = await this.ytdlp.status();
    if (!engine.available) {
      throw new MediaUnavailableError(
        'Downloading is not available on this deployment because the media engine is not enabled.',
        { platform: this.platform, engineEnabled: engine.enabled, reason: engine.reason },
      );
    }
    if (!format?.id?.startsWith('yt:')) {
      throw new ValidationError('The selected format does not belong to the YouTube provider.', { field: 'formatId' });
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
        throw new UnsupportedError('This selection has no video stream. Choose a video quality to download.', {
          formatId: format.id,
        });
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
      allowedHosts: ['*.googlevideo.com', '*.youtube.com', '*.ytimg.com', '*.googleusercontent.com'],
    };
  }

  getProviderCapabilities() {
    const engineAvailable = this.ytdlp.cachedStatus?.available === true;
    const limitations = [];
    if (!engineAvailable) {
      limitations.push(
        this.ytdlp.enabled
          ? 'Stream discovery is temporarily unavailable because the media engine did not start on this server.'
          : 'Metadata only: stream discovery requires ENABLE_YTDLP=true and a local yt-dlp + FFmpeg installation.',
      );
    }
    limitations.push('DRM-protected, private, members-only, age-restricted and geo-blocked content is never accessed.');
    limitations.push('Process only media you own or have permission to download.');
    return {
      platform: this.platform,
      displayName: this.displayName,
      enabled: true,
      requiresEngine: true,
      metadata: true,
      metadataSource: this.config.YOUTUBE_API_KEY ? 'youtube-data-api-v3 + oembed' : 'youtube-oembed',
      formatDiscovery: engineAvailable,
      download: engineAvailable,
      audioOnly: engineAvailable,
      merge: engineAvailable,
      limitations,
    };
  }
}

/** PT1H2M3S -> 3723 */
export function parseIso8601Duration(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  const total =
    (Number(days ?? 0) * 86400) +
    (Number(hours ?? 0) * 3600) +
    (Number(minutes ?? 0) * 60) +
    Number(seconds ?? 0);
  return Number.isFinite(total) && total > 0 ? Math.round(total) : null;
}

function formatYtDate(value) {
  const raw = String(value);
  if (!/^\d{8}$/.test(raw)) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}
