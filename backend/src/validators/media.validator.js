import { z } from 'zod';
import { ValidationError } from '../utils/errors.js';

/** Access token presented by the client that created a job. */
export const accessTokenSchema = z
  .string()
  .trim()
  .min(16, 'An access token is required to read this job.')
  .max(200, 'The access token is not valid.')
  .regex(/^[A-Za-z0-9_-]+$/, 'The access token is not valid.');

export function readAccessToken(req) {
  const header = req.get('x-job-token');
  const query = typeof req.query?.token === 'string' ? req.query.token : null;
  const body = typeof req.body?.accessToken === 'string' ? req.body.accessToken : null;
  return header ?? query ?? body ?? null;
}

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export function assertAccessToken(token) {
  const result = accessTokenSchema.safeParse(token ?? '');
  if (!result.success) {
    throw new ValidationError('A valid job access token is required.', [
      { field: 'token', message: result.error.issues[0].message },
    ]);
  }
  return result.data;
}
