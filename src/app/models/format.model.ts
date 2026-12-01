export type FormatKind = 'video+audio' | 'video' | 'audio';

export interface FormatResolution {
  width: number | null;
  height: number | null;
  label: string | null;
}

/**
 * A media format exactly as reported by the backend. Nothing here is derived client-side:
 * if the server did not report a resolution, size or codec, the field is null.
 */
export interface MediaFormat {
  id: string;
  kind: FormatKind;
  /** The container the finished file will have (decided by the server from the real codecs). */
  container: string;
  /** Container the source stream actually arrives in, when it differs from `container`. */
  sourceContainer?: string | null;
  extension?: string | null;
  label: string;
  qualityLabel?: string | null;
  resolution: FormatResolution;
  videoCodec: string | null;
  audioCodec: string | null;
  fps: number | null;
  bitrateKbps: number | null;
  fileSizeBytes: number | null;
  fileSizeIsEstimate: boolean;
  hasAudio: boolean;
  videoOnly?: boolean;
  downloadable: boolean;
  requiresMux: boolean;
  /** True when the server must re-encode the audio to fit the container (e.g. Opus → AAC for MP4). */
  audioTranscode?: boolean;
  audioTarget?: string | null;
  qualityRank: number;
  notes: string[];
}

export interface FormatSummary {
  videoCount: number;
  audioCount: number;
  hasDownloadable: boolean;
  maxHeight: number | null;
  audioOnlyAvailable: boolean;
}

/** Groups the catalogue for the two tabs of the format selector. */
export interface FormatGroups {
  video: MediaFormat[];
  audio: MediaFormat[];
}
