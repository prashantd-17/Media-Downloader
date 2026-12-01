import { describe, expect, it } from 'vitest';
import {
  audioAvailabilityLabel,
  describeFormat,
  formatBadges,
  formatTechnicalDetails,
  formatTitle,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatEta,
  formatRelativeExpiry,
  sizeLabel,
  stageIndex,
  stageTrack,
} from './format';
import { audioFormat, mediaFormat } from '../testing/fixtures';

describe('formatBytes', () => {
  it('renders an em dash for missing or invalid input rather than "0 B"', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });

  it('formats zero and byte values without decimals', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
  });

  it('uses binary units with one decimal below 100', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('drops decimals at and above 100 units', () => {
    expect(formatBytes(104_857_600)).toBe('100 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
  });
});

describe('formatDuration', () => {
  it('handles missing and zero', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(-2)).toBe('—');
    expect(formatDuration(0)).toBe('0:00');
  });

  it('renders mm:ss and h:mm:ss', () => {
    expect(formatDuration(372)).toBe('6:12');
    expect(formatDuration(59)).toBe('0:59');
    expect(formatDuration(3723)).toBe('1:02:03');
  });
});

describe('formatEta', () => {
  it('returns null when there is nothing to report', () => {
    expect(formatEta(null)).toBeNull();
    expect(formatEta(0)).toBeNull();
  });

  it('describes seconds and minutes', () => {
    expect(formatEta(30)).toBe('about 30s remaining');
    expect(formatEta(90)).toBe('about 2 min remaining');
  });
});

describe('formatDateTime', () => {
  it('returns an em dash for missing or unparsable values', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
  });

  it('renders a readable timestamp', () => {
    expect(formatDateTime('2026-01-01T10:30:00Z')).toMatch(/2026/);
  });
});

describe('formatRelativeExpiry', () => {
  const now = new Date('2026-01-01T00:00:00Z').getTime();

  it('returns null when no expiry was reported', () => {
    expect(formatRelativeExpiry(null, now)).toBeNull();
    expect(formatRelativeExpiry('nope', now)).toBeNull();
  });

  it('reports expired files', () => {
    expect(formatRelativeExpiry('2025-12-31T23:59:00Z', now)).toBe('expired');
  });

  it('rounds up to whole minutes', () => {
    expect(formatRelativeExpiry('2026-01-01T00:00:30Z', now)).toBe('expires in under a minute');
    expect(formatRelativeExpiry('2026-01-01T00:12:00Z', now)).toBe('expires in 12 min');
  });
});

describe('describeFormat', () => {
  it('lists container, codecs and frame rate', () => {
    expect(describeFormat(mediaFormat())).toBe('MP4 · h264 · aac · 30 fps');
  });

  it('states "no audio" instead of omitting the fact', () => {
    const videoOnly = mediaFormat({ audioCodec: null, hasAudio: false, fps: null });
    expect(describeFormat(videoOnly)).toBe('MP4 · h264 · no audio');
  });
});

describe('audioAvailabilityLabel', () => {
  it('distinguishes audio-only, silent and muxed formats', () => {
    expect(audioAvailabilityLabel(audioFormat())).toBe('Audio only');
    expect(audioAvailabilityLabel(mediaFormat({ hasAudio: false, requiresMux: false }))).toBe('Video only');
    expect(audioAvailabilityLabel(mediaFormat({ requiresMux: true }))).toBe('Sound combined on the server');
    expect(audioAvailabilityLabel(mediaFormat({ requiresMux: false }))).toBe('Video + sound');
  });
});

describe('formatTitle', () => {
  it('reads as plain language: quality · file type · contents', () => {
    expect(formatTitle(mediaFormat())).toBe('1080p · MP4 · Video + sound');
    expect(formatTitle(mediaFormat({ hasAudio: false, requiresMux: false, kind: 'video' }))).toBe('1080p · MP4 · Video only');
    expect(formatTitle(audioFormat())).toBe('128 kbps · M4A · Audio only'.replace(' · Audio only', ''));
  });

  it('never mentions codecs or tools in the headline', () => {
    const title = formatTitle(mediaFormat({ videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2' }));
    expect(title).not.toMatch(/avc1|mp4a|h264|aac/i);
  });
});

describe('formatBadges', () => {
  it('says plainly when sound is prepared for the chosen format', () => {
    const badges = formatBadges(mediaFormat({ audioCodec: 'opus', audioTranscode: true, audioTarget: 'aac' }));
    expect(badges.map((badge) => badge.label)).toContain('Sound prepared for this format');
  });

  it('marks combined output and estimates without jargon', () => {
    const labels = formatBadges(mediaFormat({ requiresMux: true, fileSizeIsEstimate: true })).map((badge) => badge.label);
    expect(labels).toContain('Picture and sound combined when ready');
    expect(labels).toContain('Approximate size');
    expect(labels.join(' ')).not.toMatch(/mux|ffmpeg|codec/i);
  });

  it('never offers a format the server marked unavailable', () => {
    const badges = formatBadges(mediaFormat({ downloadable: false }));
    expect(badges[0]).toEqual({ label: 'Not available on this server', tone: 'warning' });
    expect(badges.some((badge) => badge.label === 'Ready to prepare')).toBe(false);
  });
});

describe('formatTechnicalDetails', () => {
  it('keeps the technical facts available but separate', () => {
    const rows = formatTechnicalDetails(mediaFormat({ sourceContainer: 'webm', audioTranscode: true, audioTarget: 'aac' }));
    const labels = rows.map((row) => row.label);
    expect(labels).toContain('File type');
    expect(labels).toContain('Original file type');
    expect(labels).toContain('Audio prepared as');
    expect(rows.find((row) => row.label === 'File type')?.value).toBe('MP4');
  });

  it('states a missing track instead of omitting it', () => {
    const rows = formatTechnicalDetails(mediaFormat({ audioCodec: null, hasAudio: false }));
    expect(rows.find((row) => row.label === 'Audio track')?.value).toBe('None');
  });
});

describe('sizeLabel', () => {
  it('never invents a size', () => {
    expect(sizeLabel(mediaFormat({ fileSizeBytes: null }))).toBe('—');
  });

  it('marks estimated sizes with a tilde', () => {
    expect(sizeLabel(mediaFormat({ fileSizeBytes: 104_857_600, fileSizeIsEstimate: true }))).toBe('~100 MB');
    expect(sizeLabel(mediaFormat({ fileSizeBytes: 104_857_600, fileSizeIsEstimate: false }))).toBe('100 MB');
  });
});

describe('stage helpers', () => {
  it('maps statuses to pipeline positions', () => {
    expect(stageIndex('queued')).toBe(0);
    expect(stageIndex('downloading')).toBe(3);
    expect(stageIndex('completed')).toBe(7);
  });

  it('omits the mux stage for formats that are not muxed', () => {
    expect(stageTrack(true)).toContain('merging');
    expect(stageTrack(false)).not.toContain('merging');
  });
});
