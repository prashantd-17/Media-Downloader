import { Router } from 'express';
import { inspectRequestSchema } from '../validators/url.validator.js';
import { validateBody } from '../middleware/validation.middleware.js';

export function createMediaRoutes({ mediaController, rateLimiters }) {
  const router = Router();
  router.post(
    '/inspect',
    rateLimiters.inspect,
    validateBody(inspectRequestSchema),
    mediaController.inspect,
  );
  return router;
}
