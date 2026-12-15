import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { registerRoute } from '../../../shared/openapi';
import { deviceTokenBodies, deviceTokenValidation } from './deviceToken.validation';
import { deviceTokenController } from './deviceToken.controller';

// Mounted at /device-tokens. Any authenticated role may register (patient, doctor, admin).
export const deviceTokenRoutes = Router();

deviceTokenRoutes.post(
  '/',
  authenticate,
  validateRequest(deviceTokenValidation.registerSchema),
  deviceTokenController.register,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'post',
  path: '/device-tokens',
  tags: ['notifications'],
  summary:
    'Authenticated. Upsert an FCM device token for the caller. Ownership is always the authenticated user (reassigns if the token was bound to another account). Response never includes the raw token. Does not delete when notificationsPermitted is false',
  security: bearer,
  request: {
    body: { required: true, content: { 'application/json': { schema: deviceTokenBodies.registerBody } } },
  },
  responses: {
    200: {
      description:
        '{ id, platform, notificationsPermitted, batteryOptimised, lastSeenAt } — raw token omitted',
    },
    400: { description: 'Validation error (missing/invalid token, platform, flags, or unknown keys including userId)' },
    401: { description: 'Not authenticated' },
  },
});
