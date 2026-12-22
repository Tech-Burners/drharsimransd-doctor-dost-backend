import { Router } from 'express';
import { z } from 'zod';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { registerRoute } from '../../../shared/openapi';
import { getHealth, HealthChecks } from './health.service';

const healthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  mongo: z.enum(['up', 'down']),
  redis: z.enum(['up', 'down']),
  worker: z.enum(['up', 'down']).openapi({
    description: 'Worker heartbeat (written every 15 s, 60 s TTL). Informational: never changes status or the HTTP code',
  }),
  uptimeSeconds: z.number(),
});

registerRoute({
  method: 'get',
  path: '/health',
  summary: 'Mongo and Redis reachability, and whether the worker is running',
  tags: ['system'],
  responses: {
    200: {
      description: 'Mongo and Redis reachable (worker up or down)',
      content: { 'application/json': { schema: healthResponse } },
    },
    503: { description: 'Mongo or Redis is down (a down worker alone never gives 503)' },
  },
});

export const createHealthRoutes = (checks?: HealthChecks): Router => {
  const router = Router();
  router.get(
    '/',
    catchAsync(async (_req, res) => {
      const report = await getHealth(checks);
      sendResponse(res, {
        statusCode: report.status === 'ok' ? 200 : 503,
        success: report.status === 'ok',
        message: report.status === 'ok' ? 'Healthy' : 'Degraded',
        data: report,
      });
    }),
  );
  return router;
};

export const healthRoutes = createHealthRoutes();
