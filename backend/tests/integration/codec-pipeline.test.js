import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

/**
 * End-to-end codec tests with real FFmpeg and real media files.
 *
 * These are the regression tests for the two reported failures:
 *   Bug 1 — Opus audio merged into MP4 (FFMPEG_FAILED at ~60 %),
 *   Bug 2 — an audio-only intermediate promoted to the final file (VERIFY_NO_VIDEO).
 *
 * Every file used here is a local fixture, so nothing depends on a live platform.
 */

let app;

before(async () => {
  app = await startTestServer({ env: { JOB_CONCURRENCY: '1', JOB_TTL_MS: '120000' } });
});

after(async () => {
  await app?.close();
  await cleanupTmp();
});

async function runJob(url, formatId) {
  const created = await app.api('/api/jobs', { method: 'POST', body: { url, formatId } });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  return app.waitForJob(created.body.data.jobId, created.body.data.accessToken);
}

async function probe(filePath) {
  return app.container.ffmpeg.probe(filePath);
}

/** The pipeline always writes `output.<container>` into the job's own directory. */
function outputPathFor(server, job) {
  return path.join(server.config.TEMP_DIR, job.id, `output.${job.output.container}`);
}

describe('codec-aware processing', () => {
  it('converts Opus to AAC when the target is MP4 instead of failing the merge', async () => {
    // sample-h264-opus.mkv is H.264 + Opus — exactly what YouTube hands over.
    const job = await runJob('https://fixture.local/sample-h264-opus', 'fx:sample-h264-opus:copy');

    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    assert.equal(job.output.container, 'mp4');
    assert.match(job.output.fileName, /\.mp4$/);
    assert.equal(job.verification.passed, true);
    assert.equal(job.verification.hasVideo, true);
    assert.equal(job.verification.hasAudio, true);

    const outputPath = outputPathFor(app, job);
    const details = await probe(outputPath);
    assert.equal(details.container, 'mp4');
    assert.equal(details.video.codec, 'h264', 'video is stream-copied, never re-encoded');
    assert.equal(details.audio.codec, 'aac', 'Opus was converted to AAC for MP4');
  });

  it('keeps VP9 + Opus in WebM without converting anything', async () => {
    const job = await runJob('https://fixture.local/sample-vp9-opus', 'fx:sample-vp9-opus:copy');

    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    assert.equal(job.output.container, 'webm');
    assert.match(job.output.fileName, /\.webm$/);

    const outputPath = outputPathFor(app, job);
    const details = await probe(outputPath);
    assert.equal(details.container, 'webm');
    assert.equal(details.video.codec, 'vp9');
    assert.equal(details.audio.codec, 'opus');
  });

  it('passes a native MP4 through untouched', async () => {
    const job = await runJob('https://fixture.local/sample-av', 'fx:sample-av:copy');
    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    assert.equal(job.output.container, 'mp4');

    const outputPath = outputPathFor(app, job);
    const details = await probe(outputPath);
    assert.equal(details.video.codec, 'h264');
    assert.equal(details.audio.codec, 'aac');
  });

  it('produces an MP3 audio file from an M4A source, with no video stream', async () => {
    const job = await runJob('https://fixture.local/sample-audio', 'fx:sample-audio:audio:mp3');
    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    assert.equal(job.output.container, 'mp3');
    assert.match(job.output.fileName, /\.mp3$/);
    assert.equal(job.verification.hasVideo, false);
    assert.equal(job.verification.hasAudio, true);

    const outputPath = outputPathFor(app, job);
    const details = await probe(outputPath);
    assert.equal(details.video, null);
    assert.equal(details.audio.codec, 'mp3');
  });

  it('copies audio into M4A when the source is already AAC', async () => {
    const job = await runJob('https://fixture.local/sample-audio', 'fx:sample-audio:audio:m4a');
    assert.equal(job.status, 'completed', JSON.stringify(job.error));
    assert.equal(job.output.container, 'm4a');

    const outputPath = outputPathFor(app, job);
    const details = await probe(outputPath);
    assert.equal(details.audio.codec, 'aac');
  });

  it('never offers an output extension that disagrees with the file', async () => {
    for (const [url, formatId] of [
      ['https://fixture.local/sample-h264-opus', 'fx:sample-h264-opus:copy'],
      ['https://fixture.local/sample-audio', 'fx:sample-audio:audio:mp3'],
    ]) {
      const job = await runJob(url, formatId);
      assert.equal(job.status, 'completed', JSON.stringify(job.error));
      const outputPath = outputPathFor(app, job);
      const details = await probe(outputPath);
      assert.equal(details.container, job.output.container);
      assert.equal(path.extname(job.output.fileName).slice(1), job.output.container);
    }
  });
});

describe('video is never faked', () => {
  it('fails with a clear reason when the only available bytes are audio', async () => {
    // A provider that claims a video stream but hands over audio-only media (the Instagram bug).
    const liar = await startTestServer({ behavior: { audioOnlySource: true } });
    try {
      const created = await liar.api('/api/jobs', {
        method: 'POST',
        body: { url: 'https://media.test/audio-only-post', formatId: 'stub:audio-only-post:merge' },
      });
      assert.equal(created.status, 202, JSON.stringify(created.body));
      const job = await liar.waitForJob(created.body.data.jobId, created.body.data.accessToken);

      assert.equal(job.status, 'failed', 'a job without a video stream must never be "completed"');
      assert.equal(job.error.code, 'SOURCE_NO_VIDEO');
      assert.equal(job.verification, null, 'no verification result may be claimed');
      assert.equal(job.actions.canDownload, false);
      assert.equal(job.output, null);

      // Nothing may be left behind that could be served as if it were the result.
      const jobDir = path.join(liar.config.TEMP_DIR, job.id);
      if (fs.existsSync(jobDir)) {
        const files = fs.readdirSync(jobDir).filter((name) => name.startsWith('output.'));
        assert.deepEqual(files, []);
      }
    } finally {
      await liar.close();
    }
  });

  it('rejects a format the provider no longer offers', async () => {
    const created = await app.api('/api/jobs', {
      method: 'POST',
      body: { url: 'https://fixture.local/sample-av', formatId: 'fx:other-fixture:copy' },
    });
    assert.equal(created.status, 422);
    assert.equal(created.body.error.code, 'UNSUPPORTED_URL');
  });
});
