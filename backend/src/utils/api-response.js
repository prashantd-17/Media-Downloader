import { AppError } from './errors.js';

/**
 * The single API envelope. Every response — success or failure — is one of these shapes:
 *   { success: true,  data: {...} }
 *   { success: false, error: { code, message, details?, requestId } }
 */
export function sendSuccess(res, data, status = 200) {
  return res.status(status).json({ success: true, data });
}

export function sendError(res, error, { requestId } = {}) {
  const appError = error instanceof AppError
    ? error
    : new AppError('An unexpected error occurred.', { code: 'INTERNAL_ERROR', status: 500, expose: false });

  const body = {
    success: false,
    error: {
      code: appError.code,
      message: appError.expose ? appError.message : 'An unexpected error occurred. The failure was logged with a request id.',
      requestId,
    },
  };

  if (appError.expose && appError.details !== undefined) {
    body.error.details = appError.details;
  }
  if (appError.retryable) {
    body.error.retryable = true;
  }
  return res.status(appError.status).json(body);
}

export function successBody(data) {
  return { success: true, data };
}

export function errorBody(error, requestId) {
  return {
    success: false,
    error: {
      code: error.code,
      message: error.expose ? error.message : 'An unexpected error occurred.',
      requestId,
      ...(error.expose && error.details !== undefined ? { details: error.details } : {}),
    },
  };
}
