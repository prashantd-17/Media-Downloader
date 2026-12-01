import { randomUUID } from 'node:crypto';
import { runWithRequestContext } from '../utils/request-store.js';

/** Attaches a correlation id and a request-scoped child logger to every request. */
export function requestContext({ logger }) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = typeof incoming === 'string' && /^[\w-]{6,64}$/.test(incoming) ? incoming : randomUUID();
    req.id = requestId;
    req.logger = logger.child({ requestId });
    req.startedAt = process.hrtime.bigint();
    res.setHeader('x-request-id', requestId);

    // Install the correlation id in async context storage so anything deeper (engine wrapper,
    // provider, FFmpeg) can attach it to its own log records without threading a parameter.
    runWithRequestContext({ requestId, route: `${req.method} ${req.originalUrl.split('?')[0]}` }, () => next());
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - req.startedAt) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      req.logger[level]('request completed', {
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        durationMs: Math.round(durationMs),
      });
    });
  };
}
