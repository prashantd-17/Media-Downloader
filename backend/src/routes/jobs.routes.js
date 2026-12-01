import { Router } from 'express';
import { createJobRequestSchema, jobParamsSchema } from '../validators/url.validator.js';
import { validateBody, validateParams } from '../middleware/validation.middleware.js';

export function createJobsRoutes({ jobsController, rateLimiters }) {
  const router = Router();
  const jobIdParam = validateParams(jobParamsSchema);

  router.post('/', rateLimiters.jobs, validateBody(createJobRequestSchema), jobsController.create);
  router.get('/:jobId', rateLimiters.general, jobIdParam, jobsController.get);
  router.get('/:jobId/events', rateLimiters.general, jobIdParam, jobsController.stream);
  router.delete('/:jobId', rateLimiters.jobs, jobIdParam, jobsController.cancel);
  router.get('/:jobId/download', rateLimiters.download, jobIdParam, jobsController.download);
  return router;
}
