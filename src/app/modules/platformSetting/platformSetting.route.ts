import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import {
  platformSettingBodies,
  platformSettingValidation,
} from './platformSetting.validation';
import { platformSettingController } from './platformSetting.controller';

// Mounted at /admin/settings. /history before any future /:id routes.
export const adminPlatformSettingRoutes = Router();

adminPlatformSettingRoutes.get(
  '/history',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(platformSettingValidation.historySchema),
  platformSettingController.history,
);

adminPlatformSettingRoutes.get(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(platformSettingValidation.getSchema),
  platformSettingController.get,
);

adminPlatformSettingRoutes.put(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(platformSettingValidation.updateSchema),
  platformSettingController.update,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'get',
  path: '/admin/settings',
  tags: ['admin'],
  summary:
    'Admin only. Read the PlatformSetting singleton (all fields). Does not create a document if missing (503)',
  security: bearer,
  responses: {
    200: { description: 'Platform settings view' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    503: { description: 'Singleton missing' },
  },
});

registerRoute({
  method: 'put',
  path: '/admin/settings',
  tags: ['admin'],
  summary:
    'Admin only. Partial update of writable fields (commission, rate windows, min wallet, urgent rates, prescription/top-up/withdrawal). Blocked fields rejected. SettingChangeLog per changed field in one transaction',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: platformSettingBodies.updateBody } },
    },
  },
  responses: {
    200: { description: 'Updated platform settings view' },
    400: { description: 'Validation / blocked field / empty body' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    503: { description: 'Singleton missing' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/settings/history',
  tags: ['admin'],
  summary:
    'Admin only. SettingChangeLog for entityType platform_setting only. Newest first. Optional from/to on changedAt',
  security: bearer,
  request: { query: platformSettingBodies.historyQuery },
  responses: {
    200: {
      description:
        'Rows { id, entityType, entityId, field, oldValue, newValue, changedBy (admin user id), changedByAdmin { id, name, email } (null if the user no longer exists), changedAt }, meta { page, limit, total, totalPage }',
    },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});
