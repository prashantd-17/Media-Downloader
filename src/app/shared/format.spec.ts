import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatCtaLabel,
  formatDateTime,
  formatDuration,
  formatOptionSubtitle,
  formatQuality,
  formatRelativeExpiry,
  formatSizeText,
  formatSummaryLine,
  formatUnavailableReason,
  stageIndex,
} from './format';
import { audioFormat, mediaFormat } from '../testing/fixtures';

describe('formatBytes', () => {
  it('uses binary units with a sensible number of digits', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(104_857_600)).toBe('100 MB');
    expect(formatBytes(1_073_741_824)).toBe('1.0 GB');
  });

  it('never invents a number it does not have', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(-5)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
  });
});

describe('formatDuration', () => {
  it('renders m:ss and h:mm:ss', () => {
    expect(formatDuration(95)).toBe('1:35');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(formatDuration(0)).toBe('0:00');
  });

  it('returns a dash for unknown values', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
  });
});

describe('formatDateTime / formatRelativeExpiry', () => {
  it('handles missing or invalid timestamps', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(formatRelativeExpiry(null)).toBeNull();
  });

  it('describes the remaining window in words', () => {
    const now = Date.parse('2026-01-01T12:00:00.000Z');
    expect(formatRelativeExpiry('2026-01-01T12:00:20.000Z', now)).toBe('Available for less than a minute');
    expect(formatRelativeExpiry('2026-01-01T12:30:00.000Z', now)).toBe('Available for 30 more minutes');
    expect(formatRelativeExpiry('2026-01-01T11:59:00.000Z', now)).toBe('expired');
  });
});

describe('formatQuality', () => {
  it('uses the resolution label for video', () => {
    expect(formatQuality(mediaFormat())).toBe('1080p');
    expect(formatQuality(mediaFormat({ resolution: { width: null, height: null, label: null } }))).toBe(
      'Standard quality',
    );
  });

  it('uses the bitrate for audio', () => {
    expect(formatQuality(audioFormat())).toBe('128 kbps');
    expect(formatQuality(audioFormat({ bitrateKbps: null }))).toBe('Standard quality');
  });
});

describe('formatOptionSubtitle', () => {
  it('says what the finished file will be', () => {
    expect(formatOptionSubtitle(mediaFormat())).toBe('MP4 · Video + audio');
    expect(formatOptionSubtitle(mediaFormat({ hasAudio: false, kind: 'video' }))).toBe('MP4 · Video only, no sound');
    expect(formatOptionSubtitle(audioFormat())).toBe('M4A · Audio only');
  });

  it('never leaks a codec name', () => {
    const subtitle = formatOptionSubtitle(mediaFormat({ videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2' }));
    expect(subtitle).not.toContain('avc1');
    expect(subtitle).not.toContain('mp4a');
  });
});

describe('formatSizeText', () => {
  it('turns an estimate into words instead of a tilde', () => {
    expect(formatSizeText(mediaFormat({ fileSizeBytes: 104_857_600, fileSizeIsEstimate: true }))).toBe('about 100 MB');
    expect(formatSizeText(mediaFormat({ fileSizeBytes: 104_857_600, fileSizeIsEstimate: false }))).toBe('100 MB');
  });

  it('admits when the size is not known', () => {
    expect(formatSizeText(mediaFormat({ fileSizeBytes: null }))).toBe('Size unknown');
  });
});

describe('formatUnavailableReason', () => {
  it('explains a blocked option and stays silent otherwise', () => {
    expect(formatUnavailableReason(mediaFormat({ downloadable: false }))).toBe('Too large for this server');
    expect(formatUnavailableReason(mediaFormat())).toBeNull();
  });
});

describe('formatCtaLabel', () => {
  it('names the choice in the button', () => {
    expect(formatCtaLabel(mediaFormat())).toBe('Download 1080p MP4');
    expect(formatCtaLabel(audioFormat())).toBe('Download M4A audio');
    expect(formatCtaLabel(mediaFormat({ resolution: { width: null, height: null, label: null } }))).toBe('Download MP4');
  });
});

describe('formatSummaryLine', () => {
  it('summarises the file in one sentence', () => {
    expect(formatSummaryLine(mediaFormat())).toBe('One MP4 file with picture and sound, about 100 MB.');
    expect(formatSummaryLine(mediaFormat({ fileSizeBytes: null }))).toBe('One MP4 file with picture and sound.');
    expect(formatSummaryLine(mediaFormat({ hasAudio: false, kind: 'video' }))).toContain('no sound');
    expect(formatSummaryLine(audioFormat())).toContain('audio file');
  });
});

describe('stageIndex', () => {
  it('orders the server stages and tolerates unknown values', () => {
    expect(stageIndex('queued')).toBe(0);
    expect(stageIndex('downloading')).toBe(3);
    expect(stageIndex('completed')).toBe(7);
    expect(stageIndex('failed')).toBe(0);
  });
});
