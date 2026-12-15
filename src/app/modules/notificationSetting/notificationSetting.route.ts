import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { registerRoute } from '../../../shared/openapi';
import {
  notificationSettingBodies,
  notificationSettingValidation,
} from './notificationSetting.validation';
import { notificationSettingController } from './notificationSetting.controller';

// Mounted at /notifications. Register /settings before any future /:id routes (Task 9.2).
export const notificationSettingRoutes = Router();

notificationSettingRoutes.get(
  '/settings',
  authenticate,
  validateRequest(notificationSettingValidation.getSchema),
  notificationSettingController.get,
);

notificationSettingRoutes.put(
  '/settings',
  authenticate,
  validateRequest(notificationSettingValidation.updateSchema),
  notificationSettingController.update,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'get',
  path: '/notifications/settings',
  tags: ['notifications'],
  summary:
    'Authenticated. Return the caller\'s per-type notification preferences. Missing document returns schema defaults (all true). Actor from token only',
  security: bearer,
  responses: {
    200: { description: '{ id | null, ...one boolean per notification type }' },
    401: { description: 'Not authenticated' },
  },
});

registerRoute({
  method: 'put',
  path: '/notifications/settings',
  tags: ['notifications'],
  summary:
    'Authenticated. Partial upsert of the caller\'s notification preferences. Unknown keys and userId rejected. Omitted types keep prior or default values',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: notificationSettingBodies.updateBody } },
    },
  },
  responses: {
    200: { description: 'Updated preferences (all type keys present)' },
    400: { description: 'Validation error (empty body, unknown keys, non-booleans, client userId)' },
    401: { description: 'Not authenticated' },
  },
});
