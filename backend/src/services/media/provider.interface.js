/**
 * Provider contract.
 *
 * Every platform integration implements this interface. The rest of the application only ever
 * talks to providers through it, so one platform's failure can never take down another, and a
 * provider is always able to say "I cannot do that" instead of pretending.
 *
 * @typedef {'youtube'|'instagram'|'fixture'} PlatformId
 *
 * @typedef {object} IdentifyResult
 * @property {PlatformId} platform
 * @property {string} contentId
 * @property {'video'|'short'|'reel'|'post'|'live'|'audio'|'unknown'} kind
 * @property {string} canonicalUrl
 *
 * @typedef {object} MediaMetadata
 * @property {string} title
 * @property {string|null} author
 * @property {number|null} durationSec  null when the authorized source does not expose duration
 * @property {string|null} thumbnailUrl
 * @property {string|null} description
 * @property {string|null} publishedAt
 * @property {string} metadataSource   which authorized integration produced this data
 *
 * @typedef {object} MediaFormat
 * @property {string} id              opaque id the client sends back when creating a job
 * @property {'video+audio'|'video'|'audio'} kind
 * @property {string} container
 * @property {string} label           human label, only from real stream data
 * @property {{ width: number|null, height: number|null, label: string|null }} resolution
 * @property {string|null} videoCodec
 * @property {string|null} audioCodec
 * @property {number|null} fps
 * @property {number|null} bitrateKbps
 * @property {number|null} fileSizeBytes
 * @property {boolean} fileSizeIsEstimate
 * @property {boolean} hasAudio
 * @property {boolean} downloadable
 * @property {boolean} requiresMux     true when video and audio are separate streams to be merged
 * @property {number} qualityRank      higher is better quality within its kind
 * @property {string[]} notes
 *
 * @typedef {object} FormatCatalogue
 * @property {MediaFormat[]} videoFormats
 * @property {MediaFormat[]} audioFormats
 * @property {string[]} limitations    honest, user-facing reasons for missing options
 *
 * @typedef {object} ProviderCapabilities
 * @property {PlatformId} platform
 * @property {string} displayName
 * @property {boolean} enabled
 * @property {boolean} metadata
 * @property {string} metadataSource
 * @property {boolean} formatDiscovery
 * @property {boolean} download
 * @property {boolean} audioOnly
 * @property {boolean} merge
 * @property {string[]} limitations
 *
 * @typedef {object} MediaSource
 * @property {'http'|'ytdlp'|'file'} transport
 * @property {string} container
 * @property {boolean} hasAudio
 * @property {boolean} requiresMux
 * @property {Array<{ url: string, kind: 'video'|'audio', headers?: Record<string,string>, container: string }>} [streams]
 * @property {{ url: string, selector: string }} [ytdlp]
 * @property {{ path: string }} [file]
 * @property {string[]} [allowedHosts]
 */

/**
 * Base class documenting the contract. Subclasses override the methods they genuinely support and
 * inherit honest `UnsupportedError` throws for the rest.
 */
export class MediaProvider {
  /** @type {PlatformId} */
  platform = 'unknown';
  displayName = 'Unknown';
  /** Hostnames this provider is allowed to receive URLs for (SSRF + routing guard). */
  hosts = [];

  /** @returns {ProviderCapabilities} */
  getProviderCapabilities() {
    throw new Error('getProviderCapabilities() must be implemented');
  }

  /**
   * @param {string} url
   * @returns {{ valid: boolean, reason?: string }}
   */
  validateUrl() {
    return { valid: false, reason: 'validateUrl() is not implemented for this provider.' };
  }

  /**
   * @param {string} url
   * @returns {Promise<IdentifyResult>}
   */
  async identifyContent() {
    throw new Error('identifyContent() must be implemented');
  }

  /** @returns {Promise<MediaMetadata>} */
  async getMetadata() {
    throw new Error('getMetadata() must be implemented');
  }

  /** @returns {Promise<FormatCatalogue>} */
  async getAvailableFormats() {
    return { videoFormats: [], audioFormats: [], limitations: ['Format discovery is not implemented for this provider.'] };
  }

  /** @returns {Promise<MediaSource>} */
  async getAuthorizedMediaSource() {
    throw new Error('getAuthorizedMediaSource() must be implemented');
  }
}

/** Structural guarantee that a registered provider exposes the full contract. */
export function assertImplementsProvider(provider) {
  const required = [
    'platform',
    'displayName',
    'getProviderCapabilities',
    'validateUrl',
    'identifyContent',
    'getMetadata',
    'getAvailableFormats',
    'getAuthorizedMediaSource',
  ];
  for (const method of required) {
    if (provider[method] === undefined) {
      throw new Error(`Provider "${provider?.platform ?? 'unknown'}" is missing "${method}".`);
    }
  }
  if (!Array.isArray(provider.hosts) || provider.hosts.length === 0) {
    throw new Error(`Provider "${provider.platform}" must declare at least one allowed host.`);
  }
  return provider;
}
