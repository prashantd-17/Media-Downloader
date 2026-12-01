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
  container: string;
  label: string;
  resolution: FormatResolution;
  videoCodec: string | null;
  audioCodec: string | null;
  fps: number | null;
  bitrateKbps: number | null;
  fileSizeBytes: number | null;
  fileSizeIsEstimate: boolean;
  hasAudio: boolean;
  downloadable: boolean;
  requiresMux: boolean;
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
