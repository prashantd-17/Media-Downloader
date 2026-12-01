import fs from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import {
  BlockedDestinationError,
  DownloadFailedError,
  FileTooLargeError,
  TimeoutError,
} from './errors.js';
import { assertSafeRemoteUrl, createGuardedLookup } from './ssrf.js';

const USER_AGENT = 'MediaDock/2.0 (+https://github.com/prashantd-17/Media-Downloader)';

function agentFor(protocol, allowedHosts) {
  const lookup = createGuardedLookup({ allowedHosts });
  return protocol === 'http:'
    ? new http.Agent({ keepAlive: true, lookup })
    : new https.Agent({ keepAlive: true, lookup });
}

/**
 * Single request with strict destination validation. Redirects are NOT followed here; the caller
 * loops so every hop passes through assertSafeRemoteUrl again.
 */
function requestOnce(url, { method = 'GET', headers = {}, allowedHosts, signal } = {}) {
  const target = assertSafeRemoteUrl(url, { allowedHosts, allowHttp: true, field: 'destination' });
  const transport = target.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    const request = transport.request(
      target,
      {
        method,
        headers: { 'user-agent': USER_AGENT, accept: '*/*', ...headers },
        agent: agentFor(target.protocol, allowedHosts),
        timeout: 0,
      },
      resolve,
    );
    request.on('error', (error) => {
      if (error instanceof BlockedDestinationError) reject(error);
      else reject(new DownloadFailedError(`Network request failed: ${error.message}`, { code: error.code }));
    });
    if (signal) {
      if (signal.aborted) {
        request.destroy(signal.reason ?? new Error('Aborted'));
        return;
      }
      signal.addEventListener('abort', () => request.destroy(signal.reason ?? new Error('Aborted')), { once: true });
    }
    request.end();
  });
}

/**
 * Request that follows a small number of redirects, validating every hop (protocol, host allowlist,
 * private-IP resolution).
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, allowedHosts?: string[], maxRedirects?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ response: http.IncomingMessage, finalUrl: string }>}
 */
export async function openStream(url, { method = 'GET', headers = {}, allowedHosts, maxRedirects = 3, signal } = {}) {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await requestOnce(current, { method, headers, allowedHosts, signal });
    const status = response.statusCode ?? 0;

    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.location;
      response.resume();
      if (!location) throw new DownloadFailedError('The server returned a redirect without a target.');
      if (hop === maxRedirects) throw new DownloadFailedError('Too many redirects while fetching the media stream.');
      current = new URL(location, current).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      response.resume();
      throw new DownloadFailedError(`The media source returned HTTP ${status}.`, { status });
    }
    return { response, finalUrl: current };
  }
  throw new DownloadFailedError('Too many redirects while fetching the media stream.');
}

/** Small JSON fetch with a byte cap — used for authorized metadata APIs (oEmbed, Data API). */
export async function fetchJson(url, { headers = {}, allowedHosts, timeoutMs = 15_000, maxBytes = 512 * 1024, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new TimeoutError('The metadata request timed out.', { code: 'METADATA_TIMEOUT' })), timeoutMs);
  const onAbort = () => controller.abort(signal.reason ?? new Error('Aborted'));
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const { response, finalUrl } = await openStream(url, {
      headers: { accept: 'application/json', ...headers },
      allowedHosts,
      signal: controller.signal,
    });
    const chunks = [];
    let total = 0;
    for await (const chunk of response) {
      total += chunk.length;
      if (total > maxBytes) {
        response.destroy();
        throw new DownloadFailedError('The metadata response was unexpectedly large.');
      }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      return { json: JSON.parse(text), finalUrl, status: response.statusCode ?? 200 };
    } catch {
      throw new DownloadFailedError('The metadata endpoint did not return valid JSON.', { finalUrl });
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Streams a remote media resource to disk without buffering it in memory.
 *
 * - enforces `maxBytes` while writing (and aborts mid-stream when exceeded),
 * - reports real progress from actual bytes received,
 * - always closes the file handle and removes partial output on failure.
 *
 * @param {string} url
 * @param {string} destPath
 * @param {{ headers?: Record<string,string>, allowedHosts?: string[], maxBytes: number, onProgress?: (p: {receivedBytes: number, totalBytes: number|null, percent: number|null}) => void, signal?: AbortSignal, timeoutMs?: number }} options
 */
export async function streamToFile(url, destPath, options) {
  const { headers = {}, allowedHosts, maxBytes, onProgress, signal, timeoutMs = 10 * 60 * 1000 } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new TimeoutError('The media download timed out.', { code: 'DOWNLOAD_TIMEOUT' })), timeoutMs);
  const onAbort = () => controller.abort(signal.reason ?? new Error('Aborted'));
  signal?.addEventListener('abort', onAbort, { once: true });

  let receivedBytes = 0;
  try {
    const { response } = await openStream(url, { headers, allowedHosts, signal: controller.signal });

    const declaredLength = Number(response.headers['content-length'] ?? 0) || null;
    if (declaredLength && declaredLength > maxBytes) {
      response.destroy();
      throw new FileTooLargeError(maxBytes, declaredLength);
    }
    const contentType = String(response.headers['content-type'] ?? '').split(';')[0].trim();

    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBytes) {
          callback(new FileTooLargeError(maxBytes, receivedBytes));
          return;
        }
        if (onProgress) {
          onProgress({
            receivedBytes,
            totalBytes: declaredLength,
            percent: declaredLength ? (receivedBytes / declaredLength) * 100 : null,
          });
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(response, meter, fs.createWriteStream(destPath, { flags: 'w' }));
    } catch (error) {
      await fs.promises.rm(destPath, { force: true }).catch(() => {});
      throw error;
    }

    const stat = await fs.promises.stat(destPath);
    if (stat.size === 0) {
      await fs.promises.rm(destPath, { force: true });
      throw new DownloadFailedError('The media source returned an empty body.');
    }
    return { bytes: stat.size, contentType, receivedBytes };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
