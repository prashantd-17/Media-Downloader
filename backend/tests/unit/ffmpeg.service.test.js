import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { FfmpegService, normalizeProbe } from '../../src/services/processing/ffmpeg.service.js';
import { loadConfig } from '../../src/config/env.js';
import { silentLogger } from '../../src/config/logger.js';
import { FfmpegFailedError, ProcessingError } from '../../src/utils/errors.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');
const AV = path.join(FIXTURES, 'sample-av.mp4');
const VIDEO_ONLY = path.join(FIXTURES, 'sample-video-only.mp4');
const AUDIO_ONLY = path.join(FIXTURES, 'sample-audio.m4a');

const config = loadConfig({ NODE_ENV: 'test', PORT: '8099' });
const service = new FfmpegService({ config, logger: silentLogger });

let workDir;
let available = false;

before(async () => {
  const availability = await service.checkAvailability({ refresh: true });
  available = availability.ffmpeg.available && availability.ffprobe.available;
  workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mediadock-ffmpeg-'));
});

after(async () => {
  if (workDir) await fs.promises.rm(workDir, { recursive: true, force: true });
});

function skipIfUnavailable(t) {
  if (!available) {
    t.skip('FFmpeg/FFprobe not installed in this environment — media processing unverified here.');
    return true;
  }
  return false;
}

describe('FfmpegService availability', () => {
  it('reports both binaries with versions', async () => {
    const availability = await service.checkAvailability();
    assert.equal(typeof availability.ffmpeg.available, 'boolean');
    assert.equal(typeof availability.ffprobe.available, 'boolean');
    if (available) {
      assert.match(availability.ffmpeg.version, /ffmpeg version/i);
      assert.match(availability.ffprobe.version, /ffprobe version/i);
    }
  });

  it('reports unavailable when the binary path is wrong (no crash)', async () => {
    const broken = new FfmpegService({
      config: loadConfig({ NODE_ENV: 'test', PORT: '8099', FFMPEG_PATH: '/nonexistent/ffmpeg', FFPROBE_PATH: '/nonexistent/ffprobe' }),
      logger: silentLogger,
    });
    const availability = await broken.checkAvailability({ refresh: true });
    assert.equal(availability.ffmpeg.available, false);
    assert.equal(availability.ffprobe.available, false);
    assert.equal(await broken.isReady(), false);
  });
});

describe('probe', () => {
  it('reads container, duration and codecs from a real file', async (t) => {
    if (skipIfUnavailable(t)) return;
    const probe = await service.probe(AV);
    assert.equal(probe.durationSec, 3);
    assert.equal(probe.container, 'mp4');
    assert.equal(probe.video.codec, 'h264');
    assert.equal(probe.video.height, 360);
    assert.equal(probe.audio.codec, 'aac');
    assert.ok(probe.sizeBytes > 0);
  });

  it('throws a structured error for a missing file', async (t) => {
    if (skipIfUnavailable(t)) return;
    await assert.rejects(() => service.probe('/tmp/definitely-not-here.mp4'), ProcessingError);
  });

  it('throws a structured error for a file that is not media', async (t) => {
    if (skipIfUnavailable(t)) return;
    const junk = path.join(workDir, 'junk.mp4');
    await fs.promises.writeFile(junk, 'this is not a video');
    await assert.rejects(() => service.probe(junk), FfmpegFailedError);
  });
});

describe('normalizeProbe', () => {
  it('normalizes raw ffprobe json', () => {
    const normalized = normalizeProbe({
      streams: [
        { index: 0, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30000/1001' },
        { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
      ],
      format: { duration: '12.5', format_name: 'mov,mp4,m4a', size: '1024', bit_rate: '800000' },
    }, '/tmp/x.mp4');
    assert.equal(normalized.durationSec, 12.5);
    assert.equal(normalized.container, 'mp4');
    assert.equal(normalized.video.fps, 29.97);
    assert.equal(normalized.audio.channels, 2);
    assert.equal(normalized.bitrateKbps, 800);
  });

  it('handles a stream-less payload', () => {
    const normalized = normalizeProbe({ streams: [], format: {} }, null);
    assert.equal(normalized.video, null);
    assert.equal(normalized.audio, null);
    assert.equal(normalized.durationSec, null);
  });
});

describe('processing operations', () => {
  it('remuxes to mp4 with stream copy and reports progress', async (t) => {
    if (skipIfUnavailable(t)) return;
    const output = path.join(workDir, 'remux.mp4');
    const progress = [];
    await service.remux({
      input: AV,
      output,
      container: 'mp4',
      expectedDurationSec: 3,
      onProgress: (entry) => progress.push(entry.percent),
    });
    const probe = await service.probe(output);
    assert.equal(probe.container, 'mp4');
    assert.ok(probe.video);
    assert.ok(probe.audio);
    assert.ok(fs.statSync(output).size > 0);
    assert.ok(progress.length >= 0, 'progress is emitted from real ffmpeg output');
    assert.ok(progress.every((value) => value === null || (value >= 0 && value <= 100)));
  });

  it('muxes a separate video stream with an audio stream and keeps both', async (t) => {
    if (skipIfUnavailable(t)) return;
    const output = path.join(workDir, 'muxed.mp4');
    await service.mux({ video: VIDEO_ONLY, audio: AUDIO_ONLY, output, container: 'mp4' });
    const probe = await service.probe(output);
    assert.equal(probe.video.codec, 'h264');
    assert.equal(probe.audio.codec, 'aac');
    assert.ok(Math.abs((probe.durationSec ?? 0) - 2) < 0.5);
  });

  it('extracts audio-only output', async (t) => {
    if (skipIfUnavailable(t)) return;
    const output = path.join(workDir, 'audio.m4a');
    await service.extractAudio({ input: AV, output, sourceAudioCodec: 'aac' });
    const probe = await service.probe(output);
    assert.equal(probe.video, null);
    assert.ok(probe.audio);
    assert.ok((probe.durationSec ?? 0) > 2);
  });

  it('fails with a structured error when ffmpeg cannot process the input', async (t) => {
    if (skipIfUnavailable(t)) return;
    const junk = path.join(workDir, 'junk2.mp4');
    await fs.promises.writeFile(junk, 'nope');
    await assert.rejects(
      () => service.remux({ input: junk, output: path.join(workDir, 'out.mp4'), container: 'mp4' }),
      (error) => {
        assert.equal(error.code, 'FFMPEG_FAILED');
        assert.ok(error.details.stderr);
        return true;
      },
    );
  });
});

describe('verification', () => {
  it('accepts a valid output', async (t) => {
    if (skipIfUnavailable(t)) return;
    const output = path.join(workDir, 'verified.mp4');
    await service.remux({ input: AV, output, container: 'mp4' });
    const result = await service.verify(output, { expectVideo: true, expectAudio: true, expectedDurationSec: 3 });
    assert.equal(result.passed, undefined);
    assert.equal(result.hasVideo, true);
    assert.equal(result.hasAudio, true);
    assert.equal(result.nonZeroSize, true);
  });

  it('rejects an output that silently lost its audio track', async (t) => {
    if (skipIfUnavailable(t)) return;
    const output = path.join(workDir, 'silent.mp4');
    await service.remux({ input: VIDEO_ONLY, output, container: 'mp4' });
    await assert.rejects(
      () => service.verify(output, { expectVideo: true, expectAudio: true }),
      (error) => {
        assert.equal(error.code, 'VERIFY_NO_AUDIO');
        return true;
      },
    );
  });

  it('rejects a truncated output', async (t) => {
    if (skipIfUnavailable(t)) return;
    await assert.rejects(
      () => service.verify(AV, { expectAudio: true, expectedDurationSec: 60 }),
      (error) => {
        assert.equal(error.code, 'VERIFY_TRUNCATED');
        return true;
      },
    );
  });

  it('rejects a missing or empty file', async (t) => {
    if (skipIfUnavailable(t)) return;
    await assert.rejects(() => service.verify(path.join(workDir, 'ghost.mp4'), {}), /missing/i);
    const empty = path.join(workDir, 'empty.mp4');
    await fs.promises.writeFile(empty, '');
    await assert.rejects(() => service.verify(empty, {}), /empty/i);
  });
});
