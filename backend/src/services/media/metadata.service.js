import { summarizeFormats } from './format.service.js';
import {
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
  constructor({ registry, config, logger }) {
    this.registry = registry;
    this.config = config;
    this.logger = logger;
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
    const capabilities = provider.getProviderCapabilities();

    const content = await provider.identifyContent(url);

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
        limitations: [`Format discovery failed: ${error.message}`],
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
      metadataError: metadataError ? { code: metadataError.code, message: metadataError.message } : null,
      inspectedAt: new Date().toISOString(),
    };
  }

  /** Re-resolves a format for a job, guaranteeing it is still actually offered. */
  async resolveFormat(url, formatId, { signal } = {}) {
    const provider = this.resolveProvider(url);
    const content = await provider.identifyContent(url);
    const catalogue = await provider.getAvailableFormats(content, { signal });
    const all = [...(catalogue.videoFormats ?? []), ...(catalogue.audioFormats ?? [])];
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
