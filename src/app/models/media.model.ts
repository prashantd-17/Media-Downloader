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
  metadataError: { code: string; message: string } | null;
  inspectedAt: string;
}
