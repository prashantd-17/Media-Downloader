import express from 'express';
import cors from 'cors';
import { requestContext } from './middleware/request-context.middleware.js';
import { securityHeaders } from './middleware/security-headers.middleware.js';
import { createRateLimiters } from './middleware/rate-limit.middleware.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { createHealthController } from './controllers/health.controller.js';
import { createMediaController } from './controllers/media.controller.js';
import { createJobsController } from './controllers/jobs.controller.js';
import { createHealthRoutes } from './routes/health.routes.js';
import { createMediaRoutes } from './routes/media.routes.js';
import { createJobsRoutes } from './routes/jobs.routes.js';
import { sendSuccess } from './utils/api-response.js';

export const JSON_BODY_LIMIT = '32kb';

/**
 * Builds the Express application from an already-wired container.
 * The app never opens a socket — server.js (or a test) owns the listener, which is what makes
 * integration tests possible against the real middleware stack.
 */
export function createApp(container) {
  const { config, logger } = container;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);

  const rateLimiters = createRateLimiters(config);

  app.use(securityHeaders());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true); // server-to-server / curl
        if (config.CORS_ORIGINS.includes(origin)) return callback(null, true);
        // Development convenience: dev servers pick a random port (and previews a random host), so
        // a loopback origin on any port is allowed outside production. Production still requires an
        // explicit CORS_ORIGINS entry — enforced at startup by the configuration validator.
        if (!config.IS_PRODUCTION && isLoopbackOrigin(origin)) return callback(null, true);
        logger.warn('blocked cross-origin request', { origin });
        return callback(null, false);
      },
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'x-job-token', 'x-request-id', 'range'],
      exposedHeaders: ['x-request-id', 'Content-Disposition', 'Content-Range', 'Accept-Ranges'],
      credentials: false,
      maxAge: 600,
    }),
  );
  app.use(requestContext({ logger }));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: JSON_BODY_LIMIT }));

  const healthController = createHealthController(container);
  const mediaController = createMediaController(container);
  const jobsController = createJobsController(container);

  app.get('/api', rateLimiters.general, (_req, res) => {
    sendSuccess(res, {
      service: 'mediadock-api',
      version: config.SERVICE_VERSION,
      endpoints: [
        'GET /api/health',
        'GET /api/health/ready',
        'POST /api/media/inspect',
        'POST /api/jobs',
        'GET /api/jobs/:jobId',
        'GET /api/jobs/:jobId/events',
        'GET /api/jobs/:jobId/download',
        'DELETE /api/jobs/:jobId',
      ],
    });
  });

  app.use('/api/health', createHealthRoutes({ healthController, rateLimiters }));
  app.use('/api/media', createMediaRoutes({ mediaController, rateLimiters }));
  app.use('/api/jobs', createJobsRoutes({ jobsController, rateLimiters }));

  app.use(notFoundHandler());
  app.use(errorHandler({ logger }));

  return app;
}

/** True for http(s) origins that point at the developer's own machine on any port. */
export function isLoopbackOrigin(origin) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(String(origin ?? ''));
}
