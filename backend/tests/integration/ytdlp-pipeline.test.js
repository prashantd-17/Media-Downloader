import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

/**
 * End-to-end pipeline through the real engine seam.
 *
 * The engine binary is the repository's deterministic fake, but everything around it is real: the
 * YouTube provider builds the stream list, two separate engine invocations run, the downloaded
 * bytes are probed, `media-plan` picks the container, FFmpeg merges, FFprobe verifies.
 *
 * Regression cover for the report "the download fails immediately with INTERNAL_ERROR" on a URL of
 * the shape `yt:616+139-drc` (premium video-only stream + DRC audio stream).
 */

let app;

before(async () => {
  app = await startTestServer({
    env: {
      ENABLE_YTDLP: 'true',
      YTDLP_PATH: path.join(import.meta.dirname, '..', 'fixtures', 'fake-ytdlp.mjs'),
      INSPECT_TIMEOUT_MS: '30000',
      DOWNLOAD_TIMEOUT_MS: '60000',
    },
  });
});

after(async () => {
  await app?.close();
  await cleanupTmp();
});

async function inspect(url) {
  const response = await app.api('/api/media/inspect', { method: 'POST', body: { url } });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

async function runJob(url, formatId) {
  const created = await app.api('/api/jobs', { method: 'POST', body: { url, formatId } });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  const job = await app.waitForJob(created.body.data.jobId, created.body.data.accessToken, { timeoutMs: 60_000 });
  return { job, token: created.body.data.accessToken };
}

describe('engine-backed pipeline', () => {
  it('merges a video+audio pair whose ids contain a hyphen', async () => {
    const url = 'https://www.youtube.com/watch?v=premiumvid1';
    const inspection = await inspect(url);
    const ids = inspection.formats.map((entry) => entry.id);
    const formatId = 'yt:616+139-drc';
    assert.ok(ids.includes(formatId), `expected ${formatId}, got ${ids.join(', ')}`);

    const { job, token } = await runJob(url, formatId);
    assert.equal(job.status, 'completed', JSON.stringify(job.error));

    // Both engine invocations ran: the trail reaches verifying and the output was really checked.
    const stages = new Set(job.history.map((entry) => entry.status));
    assert.ok(stages.has('downloading'), [...stages].join(','));
    assert.ok(stages.has('verifying'), [...stages].join(','));
    assert.equal(job.verification.passed, true);
    assert.equal(job.verification.hasVideo, true);
    assert.equal(job.verification.hasAudio, true);
    assert.ok(job.output.sizeBytes > 1000);
    assert.equal(job.error, null);

    // The catalogue guessed WebM (VP9 + Opus) but the delivered bytes are H.264 + AAC, so the plan
    // followed the probe and produced a container that genuinely holds those codecs.
    const probed = await app.container.ffmpeg.probe(path.join(app.tempDir, job.id, `output.${job.output.container}`));
    assert.equal(probed.video.codec, 'h264');
    assert.equal(probed.audio.codec, 'aac');
    assert.ok(['mp4', 'mkv'].includes(job.output.container), job.output.container);

    const response = await fetch(`${app.baseUrl}/api/jobs/${job.id}/download`, {
      headers: { 'x-job-token': token },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
  });

  it('fails honestly when an advertised stream disappears', async () => {
    const url = 'https://www.youtube.com/watch?v=formatgone1';
    const { job } = await runJob(url, 'yt:137+140');
    assert.equal(job.status, 'failed');
    assert.equal(job.error.code, 'PROVIDER_FORMAT_UNAVAILABLE');
    assert.equal(job.output, null);
    assert.equal(job.verification, null);
  });

  it('never reports completion when the engine exits without producing a file', async () => {
    const url = 'https://www.youtube.com/watch?v=nofile00001';
    const { job } = await runJob(url, 'yt:137+140');
    assert.equal(job.status, 'failed');
    assert.equal(job.error.code, 'PROVIDER_NO_OUTPUT');
    assert.equal(job.output, null);
    assert.equal(job.verification, null);
  });
});
