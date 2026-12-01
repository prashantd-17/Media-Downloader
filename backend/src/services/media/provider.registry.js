import { UnsupportedProviderError } from '../../utils/errors.js';
import { assertImplementsProvider } from './provider.interface.js';

/**
 * Registry of platform adapters. Routing is host-based: a URL is only ever handed to the provider
 * that declares that host, which doubles as the first line of SSRF defence.
 */
export class ProviderRegistry {
  constructor({ logger } = {}) {
    /** @type {Map<string, import('./provider.interface.js').MediaProvider>} */
    this.providers = new Map();
    this.logger = logger;
  }

  register(provider) {
    assertImplementsProvider(provider);
    if (this.providers.has(provider.platform)) {
      throw new Error(`Provider "${provider.platform}" is already registered.`);
    }
    this.providers.set(provider.platform, provider);
    this.logger?.debug?.('provider registered', { platform: provider.platform, hosts: provider.hosts });
    return this;
  }

  /** @param {string} platform */
  get(platform) {
    const provider = this.providers.get(platform);
    if (!provider) throw new UnsupportedProviderError(platform);
    return provider;
  }

  has(platform) {
    return this.providers.has(platform);
  }

  list() {
    return [...this.providers.values()];
  }

  /**
   * Finds the provider that owns a URL. Returns null when nothing matches — callers decide whether
   * that is a 422 or a validation error.
   * @param {string} url
   */
  detect(url) {
    let parsed;
    try {
      parsed = new URL(String(url).trim());
    } catch {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
    for (const provider of this.providers.values()) {
      const matches = provider.hosts.some((host) => {
        const rule = host.toLowerCase();
        if (rule.startsWith('*.')) {
          const base = rule.slice(2);
          return hostname === base || hostname.endsWith(`.${base}`);
        }
        return hostname === rule;
      });
      if (matches) return provider;
    }
    return null;
  }

  /** Public capability snapshot used by /api/health and the frontend platform picker. */
  capabilities() {
    return this.list().map((provider) => {
      try {
        return provider.getProviderCapabilities();
      } catch (error) {
        return {
          platform: provider.platform,
          displayName: provider.displayName,
          enabled: false,
          requiresEngine: true,
          metadata: false,
          metadataSource: 'none',
          formatDiscovery: false,
          download: false,
          audioOnly: false,
          merge: false,
          limitations: [`Capability probe failed: ${error.message}`],
        };
      }
    });
  }
}
