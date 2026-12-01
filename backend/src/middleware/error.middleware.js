import { AppError, NotFoundError, PayloadTooLargeError, toAppError } from '../utils/errors.js';
import { sendError } from '../utils/api-response.js';

export function notFoundHandler() {
  return (req, _res, next) => {
    next(new NotFoundError(`No route matches ${req.method} ${req.path}`, 'ROUTE_NOT_FOUND'));
  };
}

/**
 * Terminal error handler. Every failure is logged with its correlation id and full cause chain,
 * then serialized through the standard envelope. Unknown errors never leak internals.
 */
export function errorHandler({ logger }) {
  // eslint-disable-next-line no-unused-vars -- Express identifies handlers by arity.
  return (error, req, res, next) => {
    let appError;

    if (error instanceof AppError) {
      appError = error;
    } else if (error?.type === 'entity.too.large' || error?.status === 413) {
      appError = new PayloadTooLargeError('The request body is larger than the allowed limit.');
    } else if (error?.type === 'entity.parse.failed') {
      appError = new AppError('The request body is not valid JSON.', {
        code: 'INVALID_JSON',
        status: 400,
        expose: true,
      });
    } else {
      appError = toAppError(error);
    }

    const logPayload = {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl.split('?')[0],
      code: appError.code,
      status: appError.status,
    };
    if (appError.status >= 500) {
      logger.error('request failed', {
        ...logPayload,
        message: appError.message,
        details: appError.details,
        cause: appError.cause?.message,
        stack: appError.cause?.stack ?? appError.stack,
      });
    } else {
      logger.warn('request rejected', { ...logPayload, message: appError.message });
    }

    // Tell a well-behaved client exactly how long to wait, when the platform told us.
    const retryAfterSec = Number(appError.details?.retryAfterSec);
    if (Number.isFinite(retryAfterSec) && retryAfterSec > 0 && !res.headersSent) {
      res.setHeader('Retry-After', String(Math.ceil(retryAfterSec)));
    }

    if (res.headersSent) {
      // SSE / streaming responses cannot switch to an error envelope.
      res.end();
      return;
    }
    sendError(res, appError, { requestId: req.id });
  };
}
