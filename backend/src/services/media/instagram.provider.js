import { MediaProvider } from './provider.interface.js';
import { ProviderError, UnsupportedError, UnsupportedUrlError } from '../../utils/errors.js';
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
 * Reality check, encoded in the capability report rather than hidden:
 *  - There is **no authorized public API** that returns Instagram media stream URLs.
 *  - The official oEmbed API exists for embedding but requires a Meta app token, and returns
 *    only embed HTML/author/thumbnail — never a downloadable media stream.
 *  - Scraping the page with a headless browser (the approach in the original repository) is an
 *    undocumented workaround that breaks constantly and violates platform terms, so it is not
 *    implemented here.
 *
 * Therefore: metadata (when a token is configured) is supported; downloading is explicitly and
 * permanently reported as unsupported.
 */
export class InstagramProvider extends MediaProvider {
  platform = 'instagram';
  displayName = 'Instagram';
  hosts = INSTAGRAM_HOSTS;

  constructor({ config, logger, fetchJson = defaultFetchJson }) {
    super();
    this.config = config;
    this.logger = logger;
    this.fetchJson = fetchJson;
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

  async getMetadata(content, { signal } = {}) {
    const token = this.config.INSTAGRAM_OEMBED_TOKEN;
    if (!token) {
      throw new UnsupportedError(
        'Instagram metadata requires an official oEmbed access token (INSTAGRAM_OEMBED_TOKEN), which this deployment has not configured. Instagram offers no anonymous, authorized metadata API.',
        { platform: this.platform, requirement: 'INSTAGRAM_OEMBED_TOKEN' },
      );
    }

    const params = new URLSearchParams({ url: content.canonicalUrl, access_token: token });
    const { json } = await this.fetchJson(`https://graph.facebook.com/v19.0/instagram_oembed?${params.toString()}`, {
      allowedHosts: ['graph.facebook.com'],
      signal,
      timeoutMs: 12_000,
    });

    if (json?.error) {
      throw new ProviderError(`Instagram oEmbed rejected the request: ${json.error.message ?? 'unknown error'}`, {
        code: 'PROVIDER_REJECTED',
        retryable: false,
      });
    }
    if (!json?.title && !json?.author_name) {
      throw new ProviderError('Instagram oEmbed returned no usable metadata.', {
        code: 'PROVIDER_MALFORMED_RESPONSE',
        retryable: false,
      });
    }

    return {
      title: json.title || json.author_name || 'Instagram media',
      author: json.author_name ?? null,
      // oEmbed does not expose duration; we do not guess it.
      durationSec: null,
      thumbnailUrl: json.thumbnail_url ?? null,
      description: null,
      publishedAt: null,
      metadataSource: 'instagram-oembed',
    };
  }

  async getAvailableFormats() {
    return {
      videoFormats: [],
      audioFormats: [],
      limitations: [
        'Instagram does not provide an authorized API that returns downloadable media streams.',
        'Metadata can be shown via the official oEmbed API, but MediaDock will not scrape private endpoints to obtain a file.',
      ],
    };
  }

  async getAuthorizedMediaSource() {
    throw new UnsupportedError(
      'Instagram downloads are not supported: no authorized public API exposes Instagram media streams. MediaDock does not scrape or bypass platform controls.',
      { platform: this.platform, capability: 'download' },
    );
  }

  getProviderCapabilities() {
    const hasToken = Boolean(this.config.INSTAGRAM_OEMBED_TOKEN);
    return {
      platform: this.platform,
      displayName: this.displayName,
      enabled: true,
      metadata: hasToken,
      metadataSource: hasToken ? 'instagram-oembed' : 'none',
      formatDiscovery: false,
      download: false,
      audioOnly: false,
      merge: false,
      limitations: [
        hasToken
          ? 'Metadata is available through the official oEmbed API. Downloading is not.'
          : 'Metadata requires INSTAGRAM_OEMBED_TOKEN; without it, Instagram URLs cannot be inspected.',
        'No authorized public API exposes Instagram media streams, so downloads are not offered at all.',
        'Browser scraping and private endpoints are deliberately not implemented.',
      ],
    };
  }
}
