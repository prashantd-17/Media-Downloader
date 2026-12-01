import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer, cleanupTmp } from '../helpers/test-server.js';

let app;

before(async () => {
  app = await startTestServer();
});

after(async () => {
  await app?.close();
  await cleanupTmp();
});

describe('API contract', () => {
  it('GET /api lists the documented endpoints', async () => {
    const response = await app.api('/api');
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.ok(response.body.data.endpoints.includes('POST /api/media/inspect'));
    assert.ok(response.body.data.endpoints.includes('GET /api/jobs/:jobId/events'));
  });

  it('GET /api/health reports real subsystem state', async () => {
    const response = await app.api('/api/health');
    assert.equal(response.status, 200);
    const data = response.body.data;
    assert.equal(response.body.success, true);
    assert.ok(['ok', 'degraded', 'down'].includes(data.status));
    assert.equal(data.checks.api.status, 'ok');
    assert.equal(typeof data.checks.ffmpeg.available, 'boolean');
    assert.equal(typeof data.checks.storage.ready, 'boolean');
    assert.equal(data.checks.worker.running, true);
    assert.ok(Array.isArray(data.providers));
    assert.ok(data.providers.some((provider) => provider.platform === 'youtube'));
    assert.ok(data.providers.some((provider) => provider.platform === 'instagram'));
    assert.equal(data.checks.mediaEngine.enabled, false);
    assert.equal(data.limits.maxFileSizeBytes > 0, true);
  });

  it('never leaks secrets, paths or environment values in health output', async () => {
    const response = await app.api('/api/health');
    const serialized = JSON.stringify(response.body);
    assert.ok(!serialized.includes(app.tempDir), 'temp path must not be exposed');
    assert.ok(!/accessToken|accessTokenHash|secret/i.test(serialized), 'no token material may be exposed');
    assert.ok(!serialized.includes(app.config.YOUTUBE_API_KEY ?? '\u0000'), 'no API key value may be exposed');
    // Naming a required environment variable in a human-readable limitation is fine; values are not.
    assert.ok(!/key=.{8,}/i.test(serialized));
  });

  it('GET /api/health/ready returns 200 when the pipeline is usable', async () => {
    const response = await app.api('/api/health/ready');
    assert.equal(response.status, 200);
    assert.equal(response.body.data.ready, true);
  });

  it('returns a structured 404 for unknown routes', async () => {
    const response = await app.api('/api/does-not-exist');
    assert.equal(response.status, 404);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'ROUTE_NOT_FOUND');
    assert.ok(response.body.error.requestId);
  });

  it('propagates the request id header', async () => {
    const response = await app.api('/api', { headers: { 'x-request-id': 'test-request-123' } });
    assert.equal(response.headers.get('x-request-id'), 'test-request-123');
  });

  it('rejects malformed JSON with a 400 envelope (not a stack trace)', async () => {
    const response = await fetch(`${app.baseUrl}/api/media/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"url": ',
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'INVALID_JSON');
    assert.ok(!JSON.stringify(body).includes('at JSON.parse'));
  });

  it('rejects an oversized body', async () => {
    const response = await fetch(`${app.baseUrl}/api/media/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/aqz-KE-bpKQ', padding: 'x'.repeat(64 * 1024) }),
    });
    const body = await response.json();
    assert.equal(response.status, 413);
    assert.equal(body.error.code, 'PAYLOAD_TOO_LARGE');
  });

  it('sets conservative security headers', async () => {
    const response = await app.api('/api/health');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('x-powered-by'), null);
  });

  it('applies the CORS allowlist', async () => {
    const allowed = await fetch(`${app.baseUrl}/api`, { headers: { origin: 'http://allowed.example' } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://allowed.example');

    const blocked = await fetch(`${app.baseUrl}/api`, { headers: { origin: 'http://evil.example' } });
    assert.equal(blocked.headers.get('access-control-allow-origin'), null);

    // A dev server that landed on a random port is still the developer's own machine.
    const loopback = await fetch(`${app.baseUrl}/api`, { headers: { origin: 'http://localhost:60979' } });
    assert.equal(loopback.headers.get('access-control-allow-origin'), 'http://localhost:60979');
  });

  it('enforces rate limits with a structured 429', async () => {
    const limited = await startTestServer({ env: { RATE_LIMIT_GENERAL: '2', RATE_LIMIT_INSPECT: '2' } });
    try {
      let response;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        response = await limited.api('/api/media/inspect', {
          method: 'POST',
          body: { url: 'https://media.test/rate-limit' },
        });
      }
      assert.equal(response.status, 429);
      assert.equal(response.body.error.code, 'RATE_LIMITED');
      assert.ok(response.body.error.details.retryAfterSeconds >= 1);
    } finally {
      await limited.close();
    }
  });
});

describe('Media inspection contract', () => {
  it('returns metadata, real formats and capabilities for a supported URL', async () => {
    const response = await app.api('/api/media/inspect', { method: 'POST', body: { url: 'https://media.test/clip' } });
    assert.equal(response.status, 200);
    const data = response.body.data;
    assert.equal(data.platform, 'stub');
    assert.equal(data.title, 'Stub fixture');
    assert.equal(data.duration, 2);
    assert.equal(data.formats.length, 1);
    assert.equal(data.audioOptions.length, 1);
    assert.equal(data.downloadable, true);
    assert.equal(data.capabilities.canCreateJob, true);
    assert.equal(data.metadataSource, 'stub');
    assert.ok(data.inspectedAt);
  });

  it('rejects an empty or malformed URL with per-field details', async () => {
    for (const body of [{}, { url: '' }, { url: 'nonsense' }, { url: 'https://not-a-platform.example/x' }]) {
      const response = await app.api('/api/media/inspect', { method: 'POST', body });
      assert.ok([400, 422].includes(response.status), `unexpected status ${response.status} for ${JSON.stringify(body)}`);
      assert.equal(response.body.success, false);
      assert.ok(response.body.error.code);
      assert.ok(response.body.error.message);
    }
  });

  it('distinguishes unsupported platform from invalid URL', async () => {
    const unsupported = await app.api('/api/media/inspect', { method: 'POST', body: { url: 'https://vimeo.com/12345' } });
    assert.equal(unsupported.status, 422);
    assert.equal(unsupported.body.error.code, 'UNSUPPORTED_PROVIDER');

    const invalid = await app.api('/api/media/inspect', { method: 'POST', body: { url: 'https://www.youtube.com/channel/UC123' } });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.error.code, 'UNSUPPORTED_URL');
  });

  it('states Instagram download limitations honestly instead of pretending', async () => {
    const response = await app.api('/api/media/inspect', {
      method: 'POST',
      body: { url: 'https://www.instagram.com/reel/C1a2B3c4D5e/' },
    });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'UNSUPPORTED_CAPABILITY');
    assert.match(response.body.error.message, /token|Instagram/i);

    const health = await app.api('/api/health');
    const instagram = health.body.data.providers.find((provider) => provider.platform === 'instagram');
    assert.equal(instagram.download, false);
    assert.equal(instagram.formatDiscovery, false);
  });

  it('reports metadata-only YouTube capability when the engine is disabled', async () => {
    const health = await app.api('/api/health');
    const youtube = health.body.data.providers.find((provider) => provider.platform === 'youtube');
    assert.equal(youtube.metadata, true);
    assert.equal(youtube.download, false);
    assert.ok(youtube.limitations.length >= 1);
  });
});
