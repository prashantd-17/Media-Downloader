import fs from 'node:fs';
import path from 'node:path';
import { MediaProvider } from './provider.interface.js';
import { MediaUnavailableError, NotFoundError, UnsupportedUrlError, ValidationError } from '../../utils/errors.js';
import { buildOutputFileName, extensionFor, resolveInside, sanitizeBaseName } from '../../utils/file-names.js';

const FIXTURE_HOSTS = ['fixture.local'];
const MEDIA_EXTENSIONS = new Set(['.mp4', '.webm', '.mkv', '.mov', '.m4a', '.mp3']);

/**
 * Local, operator-controlled media provider.
 *
 * It exists so the *entire* pipeline (inspect → validate → download → FFmpeg mux/extract →
 * FFprobe verification → cleanup) can be exercised end to end with real files, without touching
 * any third-party platform. It is disabled unless ENABLE_FIXTURE_PROVIDER=true and the
 * configuration refuses to allow that in production.
 */
export class FixtureProvider extends MediaProvider {
  platform = 'fixture';
  displayName = 'Local fixtures';
  hosts = FIXTURE_HOSTS;

  constructor({ config, logger, ffmpeg }) {
    super();
    this.config = config;
    this.logger = logger;
    this.ffmpeg = ffmpeg;
    this.directory = config.FIXTURE_DIR;
  }

  #resolveFile(fixtureId) {
    if (!/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(fixtureId)) {
      throw new ValidationError('Invalid fixture identifier.', { field: 'url' });
    }
    for (const extension of MEDIA_EXTENSIONS) {
      const candidate = resolveInside(this.directory, `${fixtureId}${extension}`);
      if (fs.existsSync(candidate)) return candidate;
    }
    throw new NotFoundError('That local fixture does not exist.', 'FIXTURE_NOT_FOUND');
  }

  listFixtures() {
    if (!fs.existsSync(this.directory)) return [];
    return fs
      .readdirSync(this.directory)
      .filter((name) => MEDIA_EXTENSIONS.has(path.extname(name).toLowerCase()))
      .map((name) => ({ id: path.basename(name, path.extname(name)), file: name }));
  }

  validateUrl(url) {
    const parsed = parseFixtureUrl(url);
    if (!parsed) return { valid: false, reason: 'Expected a fixture URL such as https://fixture.local/sample-av' };
    return { valid: true };
  }

  async identifyContent(url) {
    const parsed = parseFixtureUrl(url);
    if (!parsed) throw new UnsupportedUrlError('That is not a fixture URL.', { platform: 'fixture' });
    return {
      platform: this.platform,
      contentId: parsed.fixtureId,
      kind: 'video',
      canonicalUrl: `https://fixture.local/${parsed.fixtureId}`,
    };
  }

  async getMetadata(content) {
    const file = this.#resolveFile(content.contentId);
    const probe = await this.ffmpeg.probe(file);
    return {
      title: `Local fixture — ${content.contentId}`,
      author: 'MediaDock test fixtures',
      durationSec: probe.durationSec,
      thumbnailUrl: null,
      description: 'Operator-controlled media used to verify the processing pipeline end to end.',
      publishedAt: null,
      metadataSource: 'local-fixture-ffprobe',
    };
  }

  async getAvailableFormats(content) {
    const file = this.#resolveFile(content.contentId);
    const probe = await this.ffmpeg.probe(file);
    const container = path.extname(file).slice(1).toLowerCase();
    const sizeBytes = fs.statSync(file).size;
    const videoFormats = [];
    const audioFormats = [];

    if (probe.video) {
      videoFormats.push({
        id: `fx:${content.contentId}:copy`,
        kind: probe.audio ? 'video+audio' : 'video',
        container,
        label: `Original · ${container.toUpperCase()} ·${probe.video.codec ? ` ${probe.video.codec}` : ''}`,
        resolution: {
          width: probe.video.width ?? null,
          height: probe.video.height ?? null,
          label: probe.video.height ? `${probe.video.height}p` : null,
        },
        videoCodec: probe.video.codec ?? null,
        audioCodec: probe.audio?.codec ?? null,
        fps: probe.video.fps ?? null,
        bitrateKbps: probe.bitrateKbps ?? null,
        fileSizeBytes: sizeBytes,
        fileSizeIsEstimate: false,
        hasAudio: Boolean(probe.audio),
        downloadable: true,
        requiresMux: false,
        qualityRank: (probe.video.height ?? 0) * 1000,
        notes: ['Passed through unchanged (stream copy) after verification.'],
      });
    }

    if (probe.audio) {
      audioFormats.push({
        id: `fx:${content.contentId}:audio`,
        kind: 'audio',
        container: 'm4a',
        label: `Audio extraction · M4A · ${probe.audio.codec ?? 'aac'}`,
        resolution: { width: null, height: null, label: null },
        videoCodec: null,
        audioCodec: probe.audio.codec ?? null,
        fps: null,
        bitrateKbps: probe.audio.bitrateKbps ?? null,
        fileSizeBytes: probe.audio.bitrateKbps
          ? Math.round((probe.audio.bitrateKbps * 1000 * (probe.durationSec ?? 0)) / 8)
          : null,
        fileSizeIsEstimate: Boolean(probe.audio.bitrateKbps),
        hasAudio: true,
        downloadable: true,
        requiresMux: false,
        qualityRank: probe.audio.bitrateKbps ?? 0,
        notes: ['Audio-only output extracted with FFmpeg and verified with FFprobe.'],
      });
    }

    return {
      videoFormats,
      audioFormats,
      limitations: videoFormats.length + audioFormats.length === 0
        ? ['The fixture contains no audio or video stream that MediaDock can process.']
        : [],
    };
  }

  async getAuthorizedMediaSource(content, format) {
    const file = this.#resolveFile(content.contentId);
    if (!format?.id?.startsWith(`fx:${content.contentId}:`)) {
      throw new ValidationError('The selected format does not belong to this fixture.', { field: 'formatId' });
    }
    const operation = format.id.split(':')[2];
    if (!['copy', 'audio'].includes(operation)) {
      throw new ValidationError('Unknown fixture operation.', { field: 'formatId' });
    }
    return {
      transport: 'file',
      container: format.container,
      hasAudio: format.hasAudio,
      requiresMux: false,
      file: { path: file },
      operation,
      allowedHosts: FIXTURE_HOSTS,
    };
  }

  /** Helper used by the pipeline to name the produced artifact. */
  buildOutputName({ title, format }) {
    const extension = extensionFor(format.container);
    return buildOutputFileName({ title: sanitizeBaseName(title), quality: format.label, extension });
  }

  getProviderCapabilities() {
    return {
      platform: this.platform,
      displayName: this.displayName,
      enabled: true,
      metadata: true,
      metadataSource: 'local-fixture-ffprobe',
      formatDiscovery: true,
      download: true,
      audioOnly: true,
      merge: true,
      limitations: [
        'Development/test provider backed by local files. Disabled in production environments.',
      ],
    };
  }
}

export function parseFixtureUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    return null;
  }
  if (!FIXTURE_HOSTS.includes(url.hostname.toLowerCase())) return null;
  const fixtureId = url.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!fixtureId || !/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(fixtureId)) return null;
  return { fixtureId };
}

export { MediaUnavailableError };
