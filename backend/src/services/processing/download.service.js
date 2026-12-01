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
        return this.#fetchYtDlp({ source, workDir, onProgress, signal });
      case 'file':
        return this.#fetchFile({ source, workDir, signal });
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

  async #fetchYtDlp({ source, workDir, onProgress, signal }) {
    if (!source.ytdlp) throw new DownloadFailedError('The provider did not return an engine selector.');
    const filePath = await this.ytdlp.download({
      url: source.ytdlp.url,
      selector: source.ytdlp.selector,
      workDir,
      mergeContainer: source.requiresMux ? (source.container === 'webm' ? 'mkv' : 'mp4') : null,
      onProgress,
      signal,
      timeoutMs: this.config.DOWNLOAD_TIMEOUT_MS,
    });
    const stat = await fs.promises.stat(filePath);
    if (stat.size > this.config.MAX_FILE_SIZE_BYTES) {
      await fs.promises.rm(filePath, { force: true });
      throw new DownloadFailedError('The downloaded media exceeds the maximum file size for this server.', {
        bytes: stat.size,
        maxBytes: this.config.MAX_FILE_SIZE_BYTES,
      });
    }
    return {
      artifacts: [{ kind: source.hasAudio ? 'video' : 'video', path: filePath, container: path.extname(filePath).slice(1), bytes: stat.size }],
      bytes: stat.size,
      alreadyMuxed: source.requiresMux,
    };
  }

  async #fetchFile({ source, workDir, signal }) {
    if (!source.file?.path) throw new DownloadFailedError('The provider returned no local file.');
    if (signal?.aborted) throw signal.reason ?? new Error('Cancelled');
    const extension = path.extname(source.file.path);
    const target = path.join(workDir, `source-file${extension}`);
    await fs.promises.copyFile(source.file.path, target);
    const stat = await fs.promises.stat(target);
    return {
      artifacts: [{ kind: 'video', path: target, container: extension.slice(1), bytes: stat.size }],
      bytes: stat.size,
      alreadyMuxed: false,
    };
  }
}

function extensionForStream(stream) {
  const container = String(stream.container ?? '').toLowerCase();
  if (['mp4', 'webm', 'm4a', 'mp3', 'opus', 'ogg', 'wav', 'mkv', 'aac'].includes(container)) return `.${container}`;
  return stream.kind === 'audio' ? '.m4a' : '.mp4';
}
