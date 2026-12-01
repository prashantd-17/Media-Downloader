import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config/env.js';

describe('configuration validation', () => {
  it('applies safe defaults', () => {
    const config = loadConfig({ NODE_ENV: 'test', PORT: '8099' });
    assert.equal(config.JOB_CONCURRENCY, 1, 'production default serializes media extraction');
    assert.equal(config.INSPECT_CACHE_TTL_MS, 120_000);
    assert.equal(config.YTDLP_MAX_ATTEMPTS, 2);
    assert.equal(config.ENABLE_YTDLP, false);
    assert.equal(config.ALLOW_PRIVATE_DESTINATIONS, false);
    assert.equal(config.TRUST_PROXY, 1);
    assert.ok(config.TEMP_DIR.endsWith('temp'));
    assert.deepEqual(config.CORS_ORIGINS, ['http://localhost:4200', 'http://127.0.0.1:4200']);
  });

  it('coerces booleans and numbers from strings', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PORT: '3000',
      ENABLE_YTDLP: 'true',
      JOB_CONCURRENCY: '4',
      CORS_ORIGINS: 'https://a.example, https://b.example',
    });
    assert.equal(config.PORT, 3000);
    assert.equal(config.ENABLE_YTDLP, true);
    assert.equal(config.JOB_CONCURRENCY, 4);
    assert.deepEqual(config.CORS_ORIGINS, ['https://a.example', 'https://b.example']);
  });

  it('rejects an out-of-range port with an actionable message', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'test', PORT: '99999' }), /Invalid environment configuration[\s\S]*PORT/);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', PORT: 'abc' }), /PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'staging' }), /NODE_ENV/);
  });

  it('never echoes secret values in validation errors', () => {
    try {
      loadConfig({ NODE_ENV: 'production', PORT: '0', YOUTUBE_API_KEY: 'super-secret-key', CORS_ORIGINS: 'https://a.example' });
      assert.fail('expected a configuration error');
    } catch (error) {
      assert.ok(!error.message.includes('super-secret-key'));
    }
  });

  it('refuses the fixture provider in production', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production', PORT: '8080', ENABLE_FIXTURE_PROVIDER: 'true', CORS_ORIGINS: 'https://app.example' }),
      /ENABLE_FIXTURE_PROVIDER/,
    );
  });

  it('refuses to disable SSRF protection in production', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production', PORT: '8080', CORS_ORIGINS: 'https://app.example', ALLOW_PRIVATE_DESTINATIONS: 'true' }),
      /ALLOW_PRIVATE_DESTINATIONS/,
    );
  });

  it('requires a CORS allowlist in production', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production', PORT: '8080', CORS_ORIGINS: '' }),
      /CORS_ORIGINS/,
    );
    assert.doesNotThrow(() =>
      loadConfig({ NODE_ENV: 'production', PORT: '8080', CORS_ORIGINS: 'https://app.example' }),
    );
  });

  it('freezes the returned configuration', () => {
    const config = loadConfig({ NODE_ENV: 'test', PORT: '8099' });
    assert.equal(Object.isFrozen(config), true);
    assert.throws(() => {
      config.PORT = 1;
    }, TypeError);
  });
});
