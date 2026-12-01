import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAPABILITY_STATUS,
  aggregateStatus,
  buildCapabilityReport,
} from '../../src/services/media/capabilities.service.js';

const tools = {
  ffmpeg: { available: true, version: '6.1', reason: null },
  ffprobe: { available: true, version: '6.1', reason: null },
  encoders: ['aac', 'libmp3lame', 'libopus'],
};

const youtube = (overrides = {}) => ({
  platform: 'youtube',
  displayName: 'YouTube',
  enabled: true,
  requiresEngine: true,
  metadata: true,
  formatDiscovery: true,
  download: true,
  limitations: [],
  ...overrides,
});

function report(overrides = {}) {
  return buildCapabilityReport({
    config: { ENABLE_YTDLP: true, MAX_FILE_SIZE_BYTES: 1 },
    media: tools,
    engine: { enabled: true, available: true, version: '2024.11.01' },
    providers: [youtube()],
    storage: { ready: true, meetsMinimum: true },
    worker: { running: true, healthy: true },
    ...overrides,
  });
}

describe('aggregateStatus', () => {
  it('reports ready only when everything is ready', () => {
    assert.equal(aggregateStatus([CAPABILITY_STATUS.READY, CAPABILITY_STATUS.READY]), CAPABILITY_STATUS.READY);
  });

  it('separates "some work" from "nothing works"', () => {
    assert.equal(
      aggregateStatus([CAPABILITY_STATUS.READY, CAPABILITY_STATUS.NOT_SUPPORTED]),
      CAPABILITY_STATUS.PARTIALLY_CONFIGURED,
    );
    assert.equal(
      aggregateStatus([CAPABILITY_STATUS.NOT_SUPPORTED, CAPABILITY_STATUS.NOT_SUPPORTED]),
      CAPABILITY_STATUS.NOT_SUPPORTED,
    );
  });

  it('surfaces configuration errors above transient ones', () => {
    assert.equal(
      aggregateStatus([CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE, CAPABILITY_STATUS.CONFIGURATION_ERROR]),
      CAPABILITY_STATUS.CONFIGURATION_ERROR,
    );
  });
});

describe('buildCapabilityReport', () => {
  it('only reports downloads ready when every dimension is ready', () => {
    const result = report();
    assert.equal(result.downloadAvailable, true);
    assert.equal(result.overall, CAPABILITY_STATUS.READY);
    assert.deepEqual(result.providers[0].dimensions, {
      toolAvailability: 'ready',
      providerConfiguration: 'ready',
      formatDiscovery: 'ready',
      download: 'ready',
      processing: 'ready',
      verification: 'ready',
    });
  });

  it('does not turn an installed binary into a working download path', () => {
    // The reported Bug 3: the engine is not enabled, yet the old health check said "available".
    const result = report({
      config: { ENABLE_YTDLP: false },
      engine: { enabled: false, available: false, reason: 'Disabled by ENABLE_YTDLP=false' },
      providers: [youtube({ formatDiscovery: false, download: false })],
    });
    assert.equal(result.downloadAvailable, false);
    assert.equal(result.providers[0].dimensions.formatDiscovery, CAPABILITY_STATUS.NOT_SUPPORTED);
    assert.equal(result.providers[0].dimensions.download, CAPABILITY_STATUS.NOT_SUPPORTED);
    assert.equal(result.providers[0].dimensions.processing, CAPABILITY_STATUS.READY);
    assert.equal(result.providers[0].status, CAPABILITY_STATUS.PARTIALLY_CONFIGURED);
    assert.match(result.summary, /describe media but cannot download/i);
    assert.ok(result.providers[0].notes.some((note) => /description-only/i.test(note)));
  });

  it('reports an enabled but crashed engine as temporarily unavailable', () => {
    const result = report({
      engine: { enabled: true, available: false, reason: 'engine exited during the version check' },
      providers: [youtube({ formatDiscovery: false, download: false })],
    });
    assert.equal(result.providers[0].dimensions.download, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
    assert.equal(result.providers[0].status, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
  });

  it('blocks downloads when the engine works but FFmpeg is missing', () => {
    const result = report({
      media: { ffmpeg: { available: false, reason: 'ffmpeg not found', version: null }, ffprobe: { available: true } },
    });
    assert.equal(result.providers[0].dimensions.processing, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
    assert.equal(result.providers[0].dimensions.download, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
    assert.equal(result.downloadAvailable, false);
    assert.equal(result.tools.find((tool) => tool.name === 'FFmpeg').status, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
  });

  it('flags a bad configured path as a configuration error', () => {
    const result = report({
      config: { ENABLE_YTDLP: true, FFMPEG_PATH: 'C:/nope/ffmpeg.exe' },
      media: { ffmpeg: { available: false, reason: 'ffmpeg not found', version: null }, ffprobe: { available: true } },
    });
    assert.equal(result.tools.find((tool) => tool.name === 'FFmpeg').status, CAPABILITY_STATUS.CONFIGURATION_ERROR);
    assert.equal(result.providers[0].dimensions.download, CAPABILITY_STATUS.CONFIGURATION_ERROR);
    assert.equal(result.overall, CAPABILITY_STATUS.CONFIGURATION_ERROR);
  });

  it('reports a provider that offers nothing at all as not supported', () => {
    const result = report({
      engine: { enabled: false, available: false, reason: 'Disabled' },
      config: { ENABLE_YTDLP: false },
      providers: [youtube({ platform: 'instagram', displayName: 'Instagram', metadata: false, formatDiscovery: false, download: false })],
    });
    assert.equal(result.providers[0].status, CAPABILITY_STATUS.NOT_SUPPORTED);
  });

  it('never claims verification without FFprobe', () => {
    const result = report({
      media: { ffmpeg: { available: true }, ffprobe: { available: false, reason: 'ffprobe not found' } },
    });
    assert.equal(result.providers[0].dimensions.verification, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
    assert.equal(result.downloadAvailable, false);
  });

  it('reports storage and queue problems separately from provider capability', () => {
    const result = report({ storage: { ready: false, meetsMinimum: true }, worker: { running: true, healthy: false } });
    assert.equal(result.pipeline.storage, CAPABILITY_STATUS.CONFIGURATION_ERROR);
    assert.equal(result.pipeline.queue, CAPABILITY_STATUS.TEMPORARILY_UNAVAILABLE);
    assert.equal(result.providers[0].dimensions.download, CAPABILITY_STATUS.READY, 'the provider itself is fine');
  });

  it('does not treat a worker that was never started as broken', () => {
    const result = report({ worker: { running: false, healthy: false } });
    assert.equal(result.pipeline.queue, CAPABILITY_STATUS.NOT_SUPPORTED);
  });

  it('always includes a human-readable label for every status', () => {
    const result = report();
    assert.equal(result.overallLabel, 'Ready');
    assert.equal(result.providers[0].dimensionLabels.download, 'Ready');
  });
});
