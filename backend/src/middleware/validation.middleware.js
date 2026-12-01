import { parseOrThrow } from '../validators/url.validator.js';

/** Replaces req.body with the parsed/validated value; throws ValidationError with field details. */
export function validateBody(schema) {
  return (req, _res, next) => {
    try {
      req.validatedBody = parseOrThrow(schema, req.body ?? {});
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function validateParams(schema, { assign = 'validatedParams' } = {}) {
  return (req, _res, next) => {
    try {
      req[assign] = parseOrThrow(schema, req.params ?? {}, { what: 'parameters' });
      next();
    } catch (error) {
      next(error);
    }
  };
}
