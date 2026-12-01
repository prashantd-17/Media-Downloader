import { z } from 'zod';
import { ValidationError } from '../utils/errors.js';

const MAX_URL_LENGTH = 2048;

/**
 * Zod schema for a user-supplied media URL. This is the *shape* check; provider-level host and
 * path validation happens in the provider registry, and SSRF screening happens in utils/ssrf.js.
 */
export const mediaUrlSchema = z
  .string({ required_error: 'A media URL is required.', invalid_type_error: 'The URL must be a string.' })
  .trim()
  .min(1, 'A media URL is required.')
  .max(MAX_URL_LENGTH, `The URL must be at most ${MAX_URL_LENGTH} characters.`)
  .refine((value) => !/[\u0000-\u001F\u007F\s]/.test(value), 'The URL must not contain whitespace or control characters.')
  .superRefine((value, ctx) => {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a complete URL including https://' });
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Only http(s) links are accepted.' });
    }
    if (parsed.username || parsed.password) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'URLs containing credentials are not accepted.' });
    }
  });

export const inspectRequestSchema = z.object({ url: mediaUrlSchema }).strict();

export const formatIdSchema = z
  .string({ required_error: 'A format id is required.' })
  .trim()
  .min(3, 'A format id is required.')
  .max(160, 'The format id is too long.')
  .regex(/^[A-Za-z0-9]+:[A-Za-z0-9][A-Za-z0-9._+:+-]*$/, 'The format id is not valid.');

export const createJobRequestSchema = z
  .object({
    url: mediaUrlSchema,
    formatId: formatIdSchema,
  })
  .strict();

export const jobIdSchema = z
  .string()
  .trim()
  .regex(/^job_[0-9a-z]{10,40}$/, 'The job id is not valid.');

export const jobParamsSchema = z.object({ jobId: jobIdSchema });

/** Converts a Zod failure into the API's ValidationError with per-field details. */
export function parseOrThrow(schema, payload, { what = 'request' } = {}) {
  const result = schema.safeParse(payload);
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => ({
    field: issue.path.join('.') || null,
    message: issue.message,
  }));
  throw new ValidationError(`Invalid ${what}.`, details);
}
