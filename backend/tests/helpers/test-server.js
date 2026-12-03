import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/config/logger.js';
import { createContainer } from '../../src/container.js';
import { createApp } from '../../src/app.js';
import { StubProvider } from './stub-provider.js';
import { startMediaServer } from './media-server.js';

const TMP_ROOT = path.join(import.meta.dirname, '..', '.tmp');

export async function ensureTmpRoot() {
  await fs.promises.mkdir(TMP_ROOT, { recursive: true });
  return TMP_ROOT;
}

/**
 * Boots the full application (real Express app, real middleware, real job pipeline) on an
 * ephemeral port, with the stub provider and a local media origin attached.
 */
export async function startTestServer({ env = {}, behavior = {}, registerStub = true } = {}) {
  await ensureTmpRoot();
  const tempDir = await fs.promises.mkdtemp(path.join(TMP_ROOT, 'storage-'));
  const media = await startMediaServer();

  const config = loadConfig({
    NODE_ENV: 'test',
    PORT: '8099',
    LOG_LEVEL: 'silent',
    TEMP_DIR: tempDir,
    // Hermetic job state: without this every test server would share backend/state/jobs.json and
    // jobs from one test would surface in the next.
    STATE_DIR: path.join(tempDir, 'state'),
    ENABLE_FIXTURE_PROVIDER: 'true',
    FIXTURE_DIR: path.join(import.meta.dirname, '..', 'fixtures'),
    // The stub origin is 127.0.0.1, so the permissive policy is required for these tests.
    ALLOW_PRIVATE_DESTINATIONS: 'true',
    RATE_LIMIT_GENERAL: '1000',
    RATE_LIMIT_INSPECT: '1000',
    RATE_LIMIT_JOBS: '1000',
    RATE_LIMIT_DOWNLOAD: '1000',
    CORS_ORIGINS: 'http://allowed.example',
    ...env,
  });

  const logger = createLogger({ level: 'silent' });
  const container = await createContainer(config, { logger });
  if (registerStub) {
    container.registry.register(new StubProvider({ origin: media.origin, logger, behavior }));
  }
  await container.worker.start();

  const app = createApp(container);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const api = async (pathname, { method = 'GET', body, headers = {}, raw = false } = {}) => {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (raw) return response;
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { parseError: true, text };
    }
    return { status: response.status, headers: response.headers, body: json };
  };

  return {
    baseUrl,
    server,
    container,
    config,
    api,
    media,
    tempDir,
    async waitForJob(jobId, token, { timeoutMs = 30_000, until = (job) => ['completed', 'failed', 'cancelled'].includes(job.status) } = {}) {
      const deadline = Date.now() + timeoutMs;
      let last = null;
      while (Date.now() < deadline) {
        const response = await api(`/api/jobs/${jobId}`, { headers: { 'x-job-token': token } });
        last = response.body?.data;
        if (last && until(last)) return last;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      throw new Error(`Job ${jobId} did not settle: ${JSON.stringify(last)}`);
    },
    async close() {
      await container.worker.stop();
      // Mirror the real SIGTERM path: flush the job snapshot before the store goes away.
      await container.persistence?.close().catch(() => {});
      await new Promise((resolve) => server.close(resolve));
      await media.close();
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    },
  };
}

export async function cleanupTmp() {
  await fs.promises.rm(TMP_ROOT, { recursive: true, force: true });
}

export const tmpRoot = TMP_ROOT;
export const osTmp = os.tmpdir();
