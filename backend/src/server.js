import 'dotenv/config';
import http from 'node:http';
import { loadConfig, describeConfig } from './config/env.js';
import { createLogger } from './config/logger.js';
import { createContainer } from './container.js';
import { createApp } from './app.js';

/**
 * Process entrypoint: validate config → wire container → start the embedded worker → listen.
 * Exits non-zero on any startup failure so orchestrators (Render, Docker, systemd) can react.
 */
async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    // Logging is not configured yet; write to stderr directly, without echoing secret values.
    process.stderr.write(`[mediadock] startup aborted: ${error.message}\n`);
    process.exit(1);
  }

  const bootstrapLogger = createLogger({ level: config.LOG_LEVEL, logDirectory: config.LOG_DIRECTORY });
  bootstrapLogger.info('starting mediadock api', describeConfig(config));

  const container = await createContainer(config, { logger: bootstrapLogger });
  const { logger } = container;

  // worker.start() also re-queues jobs that were still waiting when the process last stopped
  // (see the onStarted hook in container.js). Interrupted jobs are failed honestly there first.
  await container.worker.start();
  const app = createApp(container);

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;

  server.on('clientError', (error, socket) => {
    logger.warn('client error', { message: error.message });
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.PORT, config.HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });

  logger.info('mediadock api listening', {
    host: config.HOST,
    port: config.PORT,
    health: `http://${config.HOST}:${config.PORT}/api/health`,
    providers: container.registry.capabilities().map((provider) => ({
      platform: provider.platform,
      download: provider.download,
      metadata: provider.metadata,
    })),
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutting down', { signal });

    const forceExit = setTimeout(() => {
      logger.error('graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 15_000);
    forceExit.unref();

    server.close();
    try {
      await container.worker.stop();
    } catch (error) {
      logger.error('worker shutdown failed', { message: error.message });
    }
    // Flush the job snapshot last: stopping the worker mutates job state (cancellations, failures),
    // and those transitions belong in the file the next boot reads.
    try {
      await container.persistence?.close();
    } catch (error) {
      logger.error('job state flush failed', { message: error.message });
    }
    clearTimeout(forceExit);
    logger.info('shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('unhandled promise rejection', {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  process.on('uncaughtException', (error) => {
    // A torn-down state is unsafe to continue from: log with full context, then exit.
    logger.error('uncaught exception; exiting', { message: error.message, stack: error.stack });
    void shutdown('uncaughtException');
  });
}

main().catch((error) => {
  process.stderr.write(`[mediadock] fatal startup error: ${error?.stack ?? error}\n`);
  process.exit(1);
});
