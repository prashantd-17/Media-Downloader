import fs from 'node:fs';
import path from 'node:path';
import { DownloadFailedError, UnsupportedError } from '../../utils/errors.js';
import { streamToFile } from '../../utils/http-client.js';

/**
 * Pulls the authorized media source onto disk.
 *
 * Three transports, one contract:
 *   - `http`  : streams provider-supplied URLs through the SSRF-guarded client (no buffering).
 *   - `ytdlp` : delegates to the operator's yt-dlp engine (it handles signed/fragmented streams).
 *   - `file`  : local fixture copy (development/testing only).
 *
 * Progress callbacks only ever receive measured values (bytes actually written).
 */
export class DownloadService {
  constructor({ config, logger, ytdlp }) {
    this.config = config;
    this.logger = logger;
    this.ytdlp = ytdlp;
  }

  /**
   * @param {{ source: import('../media/provider.interface.js').MediaSource, workDir: string, maxBytes?: number, onProgress?: (p: {percent: number|null, bytes: number|null}) => void, signal?: AbortSignal }} options
   */
  async fetch({ source, workDir, maxBytes = this.config.MAX_FILE_SIZE_BYTES, onProgress, signal }) {
    switch (source.transport) {
      case 'http':
        return this.#fetchHttp({ source, workDir, maxBytes, onProgress, signal });
      case 'ytdlp':
        return this.#fetchYtDlp({ source, workDir, maxBytes, onProgress, signal });
      case 'file':
        return this.#fetchFile({ source, workDir, maxBytes, signal });
      default:
        throw new UnsupportedError(`Unsupported download transport "${source.transport}".`, {
          transport: source.transport,
        });
    }
  }

  async #fetchHttp({ source, workDir, maxBytes, onProgress, signal }) {
    const streams = Array.isArray(source.streams) ? source.streams : [];
    if (streams.length === 0) {
      throw new DownloadFailedError('The provider returned no media streams to download.');
    }
    const paths = [];
    const totals = streams.length;

    for (const [index, stream] of streams.entries()) {
      const target = path.join(workDir, `source-${stream.kind}-${index}${extensionForStream(stream)}`);
      const result = await streamToFile(stream.url, target, {
        headers: stream.headers,
        allowedHosts: source.allowedHosts,
        maxBytes,
        signal,
        timeoutMs: this.config.DOWNLOAD_TIMEOUT_MS,
        onProgress: (progress) => {
          if (!onProgress) return;
          const share = 100 / totals;
          const base = index * share;
          const within = progress.percent === null ? 0 : (progress.percent / 100) * share;
          onProgress({
            percent: progress.percent === null ? null : base + within,
            bytes: progress.receivedBytes,
          });
        },
      });
      paths.push({ kind: stream.kind, path: target, container: stream.container, bytes: result.bytes });
    }
    return { artifacts: paths, bytes: paths.reduce((sum, entry) => sum + entry.bytes, 0) };
  }

  /**
   * Downloads one or more engine streams.
   *
   * The provider hands us *streams* (`video` and/or `audio` selectors) rather than one merged
   * format, because MediaDock performs the merge itself: that is the only way to guarantee the
   * final container matches the codecs. Progress is weighted by expected size when the catalogue
   * knew it, and split evenly otherwise — always from bytes actually written.
   */
  async #fetchYtDlp({ source, workDir, maxBytes, onProgress, signal }) {
    const streams = Array.isArray(source.streams) && source.streams.length > 0
      ? source.streams
      : source.ytdlp
        ? [{ kind: 'video', selector: source.ytdlp.selector, bytes: null }]
        : [];
    if (streams.length === 0) throw new DownloadFailedError('The provider did not return an engine selector.');

    const url = source.ytdlp?.url ?? source.url;
    const weights = resolveWeights(streams);
    const artifacts = [];
    let totalBytes = 0;

    for (const [index, stream] of streams.entries()) {
      const baseName = streams.length === 1 ? 'source' : `source-${stream.kind}`;
      const before = weights.slice(0, index).reduce((sum, weight) => sum + weight, 0);

      const filePath = await this.ytdlp.downloadStream({
        url,
        selector: stream.selector,
        workDir,
        baseName,
        signal,
        timeoutMs: this.config.DOWNLOAD_TIMEOUT_MS,
        onProgress: (progress) => {
          if (!onProgress) return;
          const share = weights[index];
          const within = progress.percent === null ? 0 : (progress.percent / 100) * share;
          onProgress({ percent: (before + within) * 100, bytes: progress.bytes });
        },
      });

      const stat = await fs.promises.stat(filePath);
      totalBytes += stat.size;
      if (totalBytes > maxBytes) {
        await fs.promises.rm(filePath, { force: true });
        throw new DownloadFailedError('The downloaded media exceeds the maximum file size for this server.', {
          bytes: totalBytes,
          maxBytes,
        });
      }
      artifacts.push({
        kind: stream.kind,
        selector: stream.selector,
        path: filePath,
        container: path.extname(filePath).slice(1),
        bytes: stat.size,
      });
    }

    return { artifacts, bytes: totalBytes, alreadyMuxed: false };
  }

  async #fetchFile({ source, workDir, maxBytes, signal }) {
    if (!source.file?.path) throw new DownloadFailedError('The provider returned no local file.');
    if (signal?.aborted) throw signal.reason ?? new Error('Cancelled');
    const extension = path.extname(source.file.path);
    const target = path.join(workDir, `source-file${extension}`);
    await fs.promises.copyFile(source.file.path, target);
    const stat = await fs.promises.stat(target);
    if (stat.size > maxBytes) {
      await fs.promises.rm(target, { force: true });
      throw new DownloadFailedError('The downloaded media exceeds the maximum file size for this server.', {
        bytes: stat.size,
        maxBytes,
      });
    }
    // The kind reflects what the provider asked for; whether the bytes really contain a video is
    // proven by probing before anything is produced (see JobService#produceOutput).
    return {
      artifacts: [{
        kind: source.operation === 'audio' ? 'audio' : 'video',
        path: target,
        container: extension.slice(1),
        bytes: stat.size,
      }],
      bytes: stat.size,
      alreadyMuxed: false,
    };
  }
}

/** Fraction of the overall progress each stream represents (sums to 1). */
function resolveWeights(streams) {
  const known = streams.map((stream) => (typeof stream.bytes === 'number' && stream.bytes > 0 ? stream.bytes : null));
  if (known.every((value) => value !== null)) {
    const total = known.reduce((sum, value) => sum + value, 0);
    return known.map((value) => value / total);
  }
  return streams.map(() => 1 / streams.length);
}

function extensionForStream(stream) {
  const container = String(stream.container ?? '').toLowerCase();
  if (['mp4', 'webm', 'm4a', 'mp3', 'opus', 'ogg', 'wav', 'mkv', 'aac'].includes(container)) return `.${container}`;
  return stream.kind === 'audio' ? '.m4a' : '.mp4';
}
