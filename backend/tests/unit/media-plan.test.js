import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAudioArgs,
  buildMergeArgs,
  buildPlan,
  buildRemuxArgs,
  containersForVideo,
  describePlan,
  normalizeCodec,
} from '../../src/services/processing/media-plan.js';

describe('buildPlan — the codec/container decision table', () => {
  it('copies H.264 + AAC into MP4 without touching a single frame', () => {
    const plan = buildPlan({ videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2', requestedContainer: 'mp4' });
    assert.equal(plan.container, 'mp4');
    assert.equal(plan.extension, 'mp4');
    assert.equal(plan.video, 'copy');
    assert.equal(plan.audio, 'copy');
    assert.equal(plan.faststart, true);
  });

  it('converts Opus to AAC for MP4 instead of writing an unplayable stream', () => {
    // This is the exact reported failure: YouTube serves VP9/Opus or H.264/Opus; MP4 cannot hold
    // Opus. The fix is to re-encode the audio track only.
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: 'opus', requestedContainer: 'mp4' });
    assert.equal(plan.container, 'mp4');
    assert.equal(plan.video, 'copy');
    assert.equal(plan.audio, 'transcode');
    assert.equal(plan.audioTarget, 'aac');
    assert.equal(plan.faststart, true);
    assert.ok(plan.reasons.some((reason) => /opus/i.test(reason)));
  });

  it('keeps VP9 + Opus in WebM losslessly', () => {
    const plan = buildPlan({ videoCodec: 'vp9', audioCodec: 'opus', requestedContainer: 'webm' });
    assert.equal(plan.container, 'webm');
    assert.equal(plan.audio, 'copy');
    assert.equal(plan.audioTarget, null);
    assert.equal(plan.faststart, false);
  });

  it('refuses to put VP9 in MP4 and moves to WebM rather than re-encoding video', () => {
    const plan = buildPlan({ videoCodec: 'vp9', audioCodec: 'opus', requestedContainer: 'mp4' });
    assert.equal(plan.container, 'webm');
    assert.equal(plan.video, 'copy');
    assert.equal(plan.audio, 'copy');
  });

  it('moves AV1 + Opus to WebM as well', () => {
    const plan = buildPlan({ videoCodec: 'av01.0.05M.08', audioCodec: 'opus', requestedContainer: 'mp4' });
    assert.equal(plan.container, 'webm');
  });

  it('picks a video container even when asked for an audio one', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: 'aac', requestedContainer: 'mp3', hasVideo: true });
    assert.equal(plan.container, 'mp4');
    assert.equal(plan.video, 'copy');
  });

  it('handles a video with no audio track', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: null, requestedContainer: 'mp4', hasVideo: true, hasAudio: false });
    assert.equal(plan.audio, 'none');
    assert.equal(plan.video, 'copy');
    assert.equal(plan.faststart, true);
  });

  it('produces M4A audio-only output, copying AAC and converting anything else', () => {
    const copied = buildPlan({ audioCodec: 'aac', requestedContainer: 'm4a', hasVideo: false });
    assert.equal(copied.container, 'm4a');
    assert.equal(copied.video, 'none');
    assert.equal(copied.audio, 'copy');
    assert.equal(copied.faststart, true);

    const converted = buildPlan({ audioCodec: 'opus', requestedContainer: 'm4a', hasVideo: false });
    assert.equal(converted.audio, 'transcode');
    assert.equal(converted.audioTarget, 'aac');
  });

  it('produces MP3 audio-only output, converting from any other codec', () => {
    const plan = buildPlan({ audioCodec: 'aac', requestedContainer: 'mp3', hasVideo: false });
    assert.equal(plan.container, 'mp3');
    assert.equal(plan.extension, 'mp3');
    assert.equal(plan.audio, 'transcode');
    assert.equal(plan.audioTarget, 'mp3');
    assert.equal(plan.faststart, false, 'MP3 has no faststart atom');

    const copied = buildPlan({ audioCodec: 'mp3', requestedContainer: 'mp3', hasVideo: false });
    assert.equal(copied.audio, 'copy');
  });

  it('falls back to a lossless container when the codecs are unknown', () => {
    const plan = buildPlan({ videoCodec: null, audioCodec: null, requestedContainer: null });
    assert.equal(plan.container, 'mp4');
    assert.equal(plan.video, 'copy');
  });

  it('never selects the experimental-strict escape hatch', () => {
    for (const [video, audio, container] of [['h264', 'opus', 'mp4'], ['vp9', 'aac', 'webm'], ['h265', 'opus', 'mp4']]) {
      const plan = buildPlan({ videoCodec: video, audioCodec: audio, requestedContainer: container });
      const args = [...buildMergeArgs({ videoPath: 'v', audioPath: 'a', outputPath: 'o', plan })];
      assert.ok(!args.includes('-strict'), `${video}/${audio} must not rely on -strict`);
      assert.ok(!args.includes('-2'));
    }
  });
});

describe('container helpers', () => {
  it('lists legal containers per video codec, best first', () => {
    assert.deepEqual(containersForVideo('h264'), ['mp4']);
    assert.deepEqual(containersForVideo('vp9'), ['webm']);
    assert.deepEqual(containersForVideo('unknown-codec'), []);
  });

  it('normalizes codec strings and rejects non-codecs', () => {
    assert.equal(normalizeCodec('avc1.4d401f'), 'h264');
    assert.equal(normalizeCodec('none'), null);
  });
});

describe('FFmpeg argument generation', () => {
  const paths = { videoPath: 'job/video.webm', audioPath: 'job/audio.webm', outputPath: 'job/output.mp4', inputPath: 'job/source.mkv' };

  it('merges with explicit stream maps, video stream copy and faststart', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: 'opus', requestedContainer: 'mp4' });
    const args = buildMergeArgs({ ...paths, plan });
    assert.deepEqual(args, [
      '-i', 'job/video.webm',
      '-i', 'job/audio.webm',
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'copy',
      '-sn', '-dn',
      '-c:a', 'aac', '-b:a', '192k', '-ac', '2',
      '-fflags', '+genpts',
      '-avoid_negative_ts', 'make_zero',
      '-movflags', '+faststart',
      'job/output.mp4',
    ]);
  });

  it('copies both streams when the container already fits', () => {
    const plan = buildPlan({ videoCodec: 'vp9', audioCodec: 'opus', requestedContainer: 'webm' });
    const args = buildMergeArgs({ ...paths, plan });
    assert.ok(args.includes('-c:v'));
    assert.equal(args[args.indexOf('-c:a') + 1], 'copy');
    assert.ok(!args.includes('-movflags'));
  });

  it('maps only the video stream when the source has no audio', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: null, requestedContainer: 'mp4', hasVideo: true, hasAudio: false });
    const args = buildMergeArgs({ ...paths, plan });
    const maps = args.filter((_arg, index) => args[index - 1] === '-map');
    assert.deepEqual(maps, ['0:v:0']);
  });

  it('remuxes a single file, keeping the audio mapping optional', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: 'aac', requestedContainer: 'mp4' });
    const args = buildRemuxArgs({ inputPath: 'job/source.mkv', outputPath: 'job/output.mp4', plan });
    assert.deepEqual(args, [
      '-i', 'job/source.mkv',
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-sn', '-dn',
      '-c:v', 'copy',
      '-c:a', 'copy',
      '-fflags', '+genpts',
      '-movflags', '+faststart',
      'job/output.mp4',
    ]);
  });

  it('extracts audio-only output with -vn and no video mapping', () => {
    const plan = buildPlan({ audioCodec: 'opus', requestedContainer: 'mp3', hasVideo: false });
    const args = buildAudioArgs({ inputPath: 'job/source.webm', outputPath: 'job/output.mp3', plan });
    assert.deepEqual(args, [
      '-i', 'job/source.webm',
      '-map', '0:a:0',
      '-vn', '-sn', '-dn',
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ac', '2',
      'job/output.mp3',
    ]);
  });

  it('describes a plan for structured logs', () => {
    const plan = buildPlan({ videoCodec: 'h264', audioCodec: 'opus', requestedContainer: 'mp4' });
    assert.deepEqual(describePlan(plan), {
      container: 'mp4',
      video: 'copy',
      audio: 'transcode',
      audioTarget: 'aac',
      faststart: true,
    });
  });
});
