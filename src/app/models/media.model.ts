import { FormatSummary, MediaFormat } from './format.model';

export type PlatformId = 'youtube' | 'instagram' | 'fixture' | 'stub' | (string & {});

/** What a platform adapter can actually do on this deployment. */
export interface ProviderCapabilities {
  platform: PlatformId;
  displayName: string;
  enabled: boolean;
  metadata: boolean;
  metadataSource: string;
  formatDiscovery: boolean;
  download: boolean;
  audioOnly: boolean;
  merge: boolean;
  limitations: string[];
}

export interface InspectCapabilities extends ProviderCapabilities {
  canCreateJob: boolean;
}

export interface MediaInspection {
  platform: PlatformId;
  platformLabel: string;
  contentId: string;
  kind: string;
  canonicalUrl: string;
  title: string | null;
  author: string | null;
  thumbnail: string | null;
  duration: number | null;
  description: string | null;
  publishedAt: string | null;
  metadataSource: string;
  formats: MediaFormat[];
  audioOptions: MediaFormat[];
  formatSummary: FormatSummary;
  capabilities: InspectCapabilities;
  limitations: string[];
  downloadable: boolean;
  /** Machine-readable outcome of stream discovery (server taxonomy), never shown to a user. */
  discovery?: DiscoveryOutcome;
  /** True when the server answered from its short-lived inspection cache. */
  cached?: boolean;
  cacheAgeMs?: number;
  metadataError: { code: string; message: string } | null;
  inspectedAt: string;
}

/**
 * The nine server-side engine categories. Kept in sync with
 * `backend/src/services/processing/engine-errors.js`; the UI only ever uses them to pick copy.
 */
export type EngineCategory =
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'EXTRACTION_FAILED'
  | 'PLAYER_CHALLENGE_FAILED'
  | 'VIDEO_UNAVAILABLE'
  | 'UNSUPPORTED_CONTENT'
  | 'EXTRACTION_TIMEOUT'
  | 'EMPTY_FORMATS'
  | 'PROCESS_FAILED';

export interface DiscoveryOutcome {
  status: 'ok' | 'failed';
  category: EngineCategory | string | null;
  retryable: boolean;
  retryAfterSec: number | null;
}
