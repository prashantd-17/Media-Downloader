import { randomUUID } from 'node:crypto';

/** Attaches a correlation id and a request-scoped child logger to every request. */
export function requestContext({ logger }) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = typeof incoming === 'string' && /^[\w-]{6,64}$/.test(incoming) ? incoming : randomUUID();
    req.id = requestId;
    req.logger = logger.child({ requestId });
    req.startedAt = process.hrtime.bigint();
    res.setHeader('x-request-id', requestId);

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
    next();
  };
}
