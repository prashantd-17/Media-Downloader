import { summarizeFormats } from './format.service.js';
import { InspectionCache } from './inspection-cache.js';
import {
  ProviderError,
  UnsupportedProviderError,
  UnsupportedUrlError,
  ValidationError,
  isAppError,
} from '../../utils/errors.js';
import { withTimeout } from '../../utils/async.js';

/**
 * Orchestrates URL → provider → metadata + honest format catalogue.
 * This is the single place that composes an inspection result, so the HTTP layer stays thin and
 * the same code path is used by POST /api/media/inspect and by the job pipeline.
 */
export class MetadataService {
  /**
   * @param {{ registry: any, config: any, logger: any, cache?: InspectionCache }} options
   */
  constructor({ registry, config, logger, cache = null }) {
    this.registry = registry;
    this.config = config;
    this.logger = logger;
    // A short-lived, per-result cache. It exists to stop one user action from becoming three
    // platform requests (inspect → create job → retry), which is what turns a soft platform limit
    // into a hard one on a shared datacenter IP. TTL is configurable and 0 disables it entirely.
    this.cache = cache ?? new InspectionCache({
      ttlMs: config?.INSPECT_CACHE_TTL_MS ?? 120_000,
      maxEntries: config?.INSPECT_CACHE_MAX_ENTRIES ?? 200,
    });
  }

  /** @param {string} url */
  resolveProvider(url) {
    if (typeof url !== 'string' || url.trim() === '') {
      throw new ValidationError('A media URL is required.', { field: 'url' });
    }
    const provider = this.registry.detect(url);
    if (!provider) {
      const parsed = safeParse(url);
      throw new UnsupportedProviderError(parsed ? parsed.hostname : url);
    }
    const validation = provider.validateUrl(url);
    if (!validation.valid) {
      throw new UnsupportedUrlError(validation.reason ?? 'That URL is not supported by this platform.', {
        platform: provider.platform,
      });
    }
    return provider;
  }

  /**
   * @param {string} url
   * @returns {Promise<{
   *   platform: string, platformLabel: string, contentId: string, kind: string,
   *   canonicalUrl: string, title: string|null, author: string|null, thumbnail: string|null,
   *   duration: number|null, description: string|null, publishedAt: string|null,
   *   metadataSource: string, formats: any[], audioOptions: any[], capabilities: any,
   *   limitations: string[], downloadable: boolean, inspectedAt: string
   * }>}
   */
  async inspect(url, { signal } = {}) {
    const provider = this.resolveProvider(url);
    const content = await provider.identifyContent(url);

    // Cache key is platform + canonical content id — never the raw URL, so `youtu.be/x?si=…` and
    // `youtube.com/watch?v=x` share one entry and nothing leaks across platforms or users.
    const cached = await this.cache.get(provider.platform, content.contentId);
    if (cached) return { ...cached.value, cached: true, cacheAgeMs: cached.ageMs };

    // Serialize concurrent inspections of the *same* media (double-click, two tabs, retry while the
    // first is still running): the first fills the cache, the rest read it instead of hitting the
    // platform again. Different media are never serialized.
    return this.cache.runExclusive(`${provider.platform}:${content.contentId}`, async () => {
      const recheck = await this.cache.get(provider.platform, content.contentId);
      if (recheck) return { ...recheck.value, cached: true, cacheAgeMs: recheck.ageMs };

      const result = await this.#inspectUncached(provider, content, { signal });
      await this.cache.set(provider.platform, content.contentId, result);
      return { ...result, cached: false, cacheAgeMs: 0 };
    });
  }

  /**
   * One uncached inspection: metadata (degradable) + format catalogue (authoritative).
   * @param {any} provider
   * @param {any} content
   */
  async #inspectUncached(provider, content, { signal } = {}) {
    const capabilities = provider.getProviderCapabilities();

    let metadata;
    let metadataError = null;
    try {
      metadata = await withTimeout(provider.getMetadata(content, { signal }), this.config.INSPECT_TIMEOUT_MS, {
        message: `${provider.displayName} metadata lookup timed out.`,
        code: 'METADATA_TIMEOUT',
      });
    } catch (error) {
      metadataError = error;
      if (!isAppError(error) || !error.expose) throw error;
      if (capabilities.formatDiscovery === false) throw error;
      this.logger?.warn?.('metadata lookup failed, continuing with stream catalogue', {
        platform: provider.platform,
        message: error.message,
      });
      metadata = {
        title: null,
        author: null,
        durationSec: null,
        thumbnailUrl: null,
        description: null,
        publishedAt: null,
        metadataSource: 'unavailable',
      };
    }

    let catalogue;
    try {
      catalogue = await withTimeout(provider.getAvailableFormats(content, { signal }), this.config.INSPECT_TIMEOUT_MS, {
        message: `${provider.displayName} format discovery timed out.`,
        code: 'FORMAT_DISCOVERY_TIMEOUT',
      });
    } catch (error) {
      if (!isAppError(error) || !error.expose) throw error;
      this.logger?.warn?.('format discovery failed', { platform: provider.platform, message: error.message });
      catalogue = {
        videoFormats: [],
        audioFormats: [],
        limitations: [error.message],
        discoveryFailed: true,
        category: error?.category ?? error?.code ?? 'EXTRACTION_FAILED',
        retryable: error?.retryable ?? false,
        retryAfterSec: error?.retryAfterSec ?? error?.details?.retryAfterSec ?? null,
      };
    }

    const limitations = [...new Set([...(catalogue.limitations ?? []), ...(capabilities.limitations ?? [])])];
    const summary = summarizeFormats(catalogue);

    return {
      platform: provider.platform,
      platformLabel: provider.displayName,
      contentId: content.contentId,
      kind: content.kind,
      canonicalUrl: content.canonicalUrl,
      title: metadata.title ?? null,
      author: metadata.author ?? null,
      thumbnail: metadata.thumbnailUrl ?? null,
      duration: metadata.durationSec ?? null,
      description: metadata.description ?? null,
      publishedAt: metadata.publishedAt ?? null,
      metadataSource: metadata.metadataSource ?? 'unknown',
      formats: catalogue.videoFormats ?? [],
      audioOptions: catalogue.audioFormats ?? [],
      formatSummary: summary,
      capabilities: {
        ...capabilities,
        canCreateJob: summary.hasDownloadable,
      },
      limitations,
      downloadable: summary.hasDownloadable,
      // The machine-readable outcome of stream discovery. `status: 'failed'` is what keeps this
      // result out of the cache and lets the UI say "the platform is limiting us" instead of
      // "no formats" (which would be a lie: we never got to look).
      discovery: {
        status: catalogue.discoveryFailed ? 'failed' : 'ok',
        category: catalogue.discoveryFailed ? (catalogue.category ?? 'EXTRACTION_FAILED') : null,
        retryable: catalogue.discoveryFailed ? Boolean(catalogue.retryable) : false,
        retryAfterSec: catalogue.discoveryFailed ? (catalogue.retryAfterSec ?? null) : null,
      },
      metadataError: metadataError ? { code: metadataError.code, message: metadataError.message } : null,
      inspectedAt: new Date().toISOString(),
    };
  }

  /**
   * Re-resolves a format for a job, guaranteeing it is still actually offered.
   *
   * This goes through `inspect()` on purpose: a job created moments after an inspection reuses the
   * cached catalogue instead of asking the platform a third time. Validity is not weakened by that,
   * because a catalogue entry is a *selector*, not a URL: the engine fetches the actual (signed)
   * stream URL when the download starts, so an expired signature can never be replayed from here.
   */
  async resolveFormat(url, formatId, { signal } = {}) {
    const provider = this.resolveProvider(url);
    const content = await provider.identifyContent(url);
    const inspection = await this.inspect(url, { signal });

    if (inspection.discovery?.status === 'failed') {
      // Discovery never produced a catalogue, so "format not available" would misdescribe what
      // happened. Surface the real category (rate limit, unavailable video, …) instead.
      const limitation = inspection.limitations.find((line) => typeof line === 'string' && line.length > 0) ?? 'Stream discovery failed.';
      throw new ProviderError(limitation, {
        code: inspection.discovery.category ?? 'EXTRACTION_FAILED',
        status: inspection.discovery.category === 'RATE_LIMITED' ? 503 : 502,
        details: { retryAfterSec: inspection.discovery.retryAfterSec ?? null },
        retryable: Boolean(inspection.discovery.retryable),
      });
    }

    const catalogue = {
      videoFormats: inspection.formats ?? [],
      audioFormats: inspection.audioOptions ?? [],
      limitations: inspection.limitations ?? [],
    };
    const all = [...catalogue.videoFormats, ...catalogue.audioFormats];
    const format = all.find((entry) => entry.id === formatId);
    if (!format) {
      const limitations = catalogue.limitations ?? [];
      throw new UnsupportedUrlError('The selected format is not available for this media.', {
        formatId,
        available: all.map((entry) => entry.id).slice(0, 50),
        limitations,
      });
    }
    if (!format.downloadable) {
      throw new UnsupportedUrlError('The selected format cannot be downloaded on this server.', {
        formatId,
        notes: format.notes,
      });
    }
    return { provider, content, format, catalogue };
  }
}

function safeParse(url) {
  try {
    return new URL(String(url).trim());
  } catch {
    return null;
  }
}
