import rateLimit from 'express-rate-limit';
import { RateLimitError } from '../utils/errors.js';

function build({ windowMs, limit, name }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // SSE connections are long-lived; only count the initial request.
    skip: (req) => req.method === 'OPTIONS',
    handler: (req, res, next) => {
      req.logger?.warn?.('rate limit exceeded', { scope: name, ip: req.ip });
      const retryAfter = Number(res.getHeader('retry-after')) || Math.ceil(windowMs / 1000);
      const error = new RateLimitError('Too many requests. Please wait before trying again.', {
        scope: name,
        retryAfterSeconds: retryAfter,
      });
      res.setHeader('retry-after', retryAfter);
      next(error);
    },
  });
}

export function createRateLimiters(config) {
  return {
    general: build({ windowMs: 60_000, limit: config.RATE_LIMIT_GENERAL, name: 'general' }),
    inspect: build({ windowMs: 60_000, limit: config.RATE_LIMIT_INSPECT, name: 'inspect' }),
    jobs: build({ windowMs: 60_000, limit: config.RATE_LIMIT_JOBS, name: 'jobs' }),
    download: build({ windowMs: 60_000, limit: config.RATE_LIMIT_DOWNLOAD, name: 'download' }),
  };
}
