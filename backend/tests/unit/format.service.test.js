import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findFormat,
  mapYtDlpFormats,
  normalizeCodec,
  parseFormatId,
  summarizeFormats,
} from '../../src/services/media/format.service.js';
import { ValidationError } from '../../src/utils/errors.js';

const MB = 1024 * 1024;

function format(overrides = {}) {
  return {
    format_id: '137',
    ext: 'mp4',
    vcodec: 'avc1.640028',
    acodec: 'none',
    width: 1920,
    height: 1080,
    fps: 30,
    tbr: 2500,
    filesize: 40 * MB,
    url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?x=1',
    ...overrides,
  };
}

describe('format normalization', () => {
  it('normalizes codec strings', () => {
    assert.equal(normalizeCodec('avc1.640028'), 'h264');
    assert.equal(normalizeCodec('hev1.1.6.L93.B0'), 'h265');
    assert.equal(normalizeCodec('mp4a.40.2'), 'aac');
    assert.equal(normalizeCodec('vp09.00.10.08'), 'vp9');
    assert.equal(normalizeCodec('av01.0.05M.08'), 'av1');
    assert.equal(normalizeCodec('none'), null);
    assert.equal(normalizeCodec(''), null);
    assert.equal(normalizeCodec(null), null);
  });
});

describe('mapYtDlpFormats', () => {
  const audio = format({ format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', width: null, height: null, filesize: 3 * MB, ext: 'm4a' });

  it('reports only formats that actually exist (no invented ladder)', () => {
    const maps = mapYtDlpFormats([format({ height: 720, format_id: '136' }), audio], { maxFileSizeBytes: 500 * MB });
    assert.equal(maps.videoFormats.length, 1);
    assert.equal(maps.videoFormats[0].resolution.height, 720);
    assert.equal(maps.videoFormats[0].resolution.label, '720p');
    // 144p/240p/360p/480p/1080p are NOT offered because the source did not provide them.
    const labels = maps.videoFormats.map((entry) => entry.resolution.label);
    assert.deepEqual(labels, ['720p']);
  });

  it('pairs a video-only stream with the best audio stream and names both selectors', () => {
    const maps = mapYtDlpFormats([format(), audio], { maxFileSizeBytes: 500 * MB });
    const merged = maps.videoFormats.find((entry) => entry.id === 'yt:137+140');
    assert.ok(merged, 'expected a merged entry');
    assert.equal(merged.requiresMux, true);
    assert.equal(merged.hasAudio, true);
    assert.equal(merged.audioCodec, 'aac');
    assert.deepEqual(merged.streams, { video: '137', audio: '140' });
    // Both streams had exact sizes, so the combined figure is exact too.
    assert.equal(merged.fileSizeIsEstimate, false);
    assert.equal(merged.fileSizeBytes, 43 * MB);
    // Audio-only outputs are offered per deliverable container.
    assert.deepEqual(maps.audioFormats.map((entry) => entry.id), ['yt:140', 'yt:140|mp3']);
    assert.equal(maps.audioFormats[0].kind, 'audio');
  });

  it('chooses a container that can actually hold the codecs (Opus is never put in MP4)', () => {
    const opus = format({ format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', width: null, height: null, filesize: 3 * MB });
    const maps = mapYtDlpFormats([format(), opus], { maxFileSizeBytes: 500 * MB });
    const merged = maps.videoFormats[0];
    assert.equal(merged.container, 'mp4', 'H.264 + Opus → MP4 with the audio converted');
    assert.equal(merged.audioTranscode, true);
    assert.equal(merged.audioTarget, 'aac');
    assert.ok(merged.notes.some((note) => /sound is prepared/i.test(note)), 'the conversion is disclosed in plain language');
    assert.equal(merged.audioCodec, 'opus', 'the source codec stays visible');

    // VP9 + Opus is native to WebM, so nothing is converted.
    const vp9 = format({ format_id: '248', ext: 'webm', vcodec: 'vp9', height: 1080 });
    const webm = mapYtDlpFormats([vp9, opus], { maxFileSizeBytes: 500 * MB });
    assert.equal(webm.videoFormats[0].container, 'webm');
    assert.equal(webm.videoFormats[0].audioTranscode, false);
  });

  it('does not offer merged entries when no audio stream exists', () => {
    const maps = mapYtDlpFormats([format()], { maxFileSizeBytes: 500 * MB });
    assert.equal(maps.videoFormats.length, 0);
    assert.ok(maps.limitations.some((note) => /no separate audio/i.test(note)));
  });

  it('keeps combined formats as a single mux-free option', () => {
    const maps = mapYtDlpFormats([format({ format_id: '22', acodec: 'mp4a.40.2', height: 720 })], { maxFileSizeBytes: 500 * MB });
    assert.equal(maps.videoFormats.length, 1);
    assert.equal(maps.videoFormats[0].requiresMux, false);
    assert.equal(maps.videoFormats[0].kind, 'video+audio');
  });

  it('excludes DRM-protected and live formats with an explicit limitation', () => {
    const drm = mapYtDlpFormats([format({ has_drm: true }), audio], { maxFileSizeBytes: 500 * MB });
    assert.equal(drm.videoFormats.length, 0);
    assert.ok(drm.limitations.some((note) => /DRM/i.test(note)));

    const live = mapYtDlpFormats([format({ is_live: true }), audio], { maxFileSizeBytes: 500 * MB });
    assert.equal(live.videoFormats.length, 0);
    assert.ok(live.limitations.some((note) => /Live streams/i.test(note)));
  });

  it('excludes storyboards and formats without a URL', () => {
    const maps = mapYtDlpFormats(
      [
        format({ format_id: 'sb0', ext: 'mhtml', format_note: 'storyboard', vcodec: 'none', acodec: 'none' }),
        format({ format_id: '999', url: undefined, fragment_base_url: undefined }),
        audio,
      ],
      { maxFileSizeBytes: 500 * MB },
    );
    assert.equal(maps.videoFormats.length, 0);
    assert.deepEqual(maps.audioFormats.map((entry) => entry.container), ['m4a', 'mp3']);
  });

  it('marks oversized formats as not downloadable instead of hiding the truth', () => {
    const maps = mapYtDlpFormats([format({ filesize: 900 * MB }), audio], { maxFileSizeBytes: 500 * MB });
    const merged = maps.videoFormats[0];
    assert.equal(merged.downloadable, false);
    assert.ok(merged.notes.some((note) => /Exceeds/.test(note)));
  });

  it('uses approximate sizes but flags them as estimates', () => {
    const maps = mapYtDlpFormats([format({ filesize: undefined, filesize_approx: 12 * MB }), audio], { maxFileSizeBytes: 500 * MB });
    const merged = maps.videoFormats[0];
    assert.equal(merged.fileSizeIsEstimate, true, 'merged size must be flagged as an estimate');
    assert.ok(merged.fileSizeBytes >= 12 * MB, 'merged size includes the audio stream');
    // A format with an exact size keeps the exact figure.
    assert.equal(maps.audioFormats[0].fileSizeBytes, 3 * MB);
    assert.equal(maps.audioFormats[0].fileSizeIsEstimate, false);
  });

  it('never offers an audio output the FFmpeg build cannot encode', () => {
    const maps = mapYtDlpFormats([audio], {
      maxFileSizeBytes: 500 * MB,
      audioOutputs: ['m4a', 'mp3'],
      availableEncoders: ['aac', 'libopus'],
    });
    assert.deepEqual(maps.audioFormats.map((entry) => entry.container), ['m4a']);
    assert.ok(maps.limitations.some((note) => /MP3/i.test(note)));
  });

  it('sorts video formats by quality, highest first', () => {
    const maps = mapYtDlpFormats(
      [format({ format_id: '18', height: 360, tbr: 500 }), format({ format_id: '137', height: 1080 }), format({ format_id: '136', height: 720, tbr: 1500 }), audio],
      { maxFileSizeBytes: 1024 * MB },
    );
    const heights = maps.videoFormats.map((entry) => entry.resolution.height);
    assert.deepEqual(heights, [1080, 720, 360]);
  });

  it('handles a malformed / empty format list without throwing', () => {
    for (const input of [null, undefined, [], [null, 'x', 42]]) {
      const maps = mapYtDlpFormats(input, { maxFileSizeBytes: 500 * MB });
      assert.equal(maps.videoFormats.length, 0);
      assert.equal(maps.audioFormats.length, 0);
    }
  });
});

describe('format ids', () => {
  it('parses a provider-prefixed selector', () => {
    assert.deepEqual(parseFormatId('yt:137+bestaudio'), { platform: 'yt', selector: '137+bestaudio' });
    assert.deepEqual(parseFormatId('fx:sample-av:copy'), { platform: 'fx', selector: 'sample-av:copy' });
  });

  it('rejects unsafe ids before they can reach a subprocess or a path', () => {
    for (const bad of ['', 'yt:', '../../etc', 'yt:;rm -rf /', '-yt:1', 'yt:' + 'a'.repeat(200), ' yt:1']) {
      assert.throws(() => parseFormatId(bad), ValidationError, `expected rejection for ${bad}`);
    }
  });

  it('finds a format in a catalogue', () => {
    const maps = mapYtDlpFormats([format(), { ...format({ format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', height: null, width: null }) }], { maxFileSizeBytes: 500 * MB });
    assert.equal(findFormat(maps, 'yt:137+140')?.kind, 'video+audio');
    assert.equal(findFormat(maps, 'nope:nope'), null);
  });

  it('summarizes availability honestly', () => {
    const none = summarizeFormats({ videoFormats: [], audioFormats: [] });
    assert.equal(none.hasDownloadable, false);
    assert.equal(none.maxHeight, null);

    const maps = mapYtDlpFormats([format(), { ...format({ format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', width: null, height: null }) }], { maxFileSizeBytes: 500 * MB });
    const summary = summarizeFormats(maps);
    assert.equal(summary.hasDownloadable, true);
    assert.equal(summary.maxHeight, 1080);
    assert.equal(summary.audioOnlyAvailable, true);
  });
});
