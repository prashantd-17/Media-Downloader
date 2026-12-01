import { Router } from 'express';

export function createHealthRoutes({ healthController, rateLimiters }) {
  const router = Router();
  router.get('/', rateLimiters.general, healthController.getHealth);
  router.get('/ready', rateLimiters.general, healthController.getReadiness);
  return router;
}
