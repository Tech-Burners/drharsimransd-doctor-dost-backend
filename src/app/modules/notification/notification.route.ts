import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { registerRoute } from '../../../shared/openapi';
import { notificationBodies, notificationValidation } from './notification.validation';
import { notificationController } from './notification.controller';

// Mounted at /notifications alongside notificationSettingRoutes (/settings).
// Order: list → read-all → :id/read so "read-all" is never captured as an id.
export const notificationRoutes = Router();

notificationRoutes.get(
  '/',
  authenticate,
  validateRequest(notificationValidation.listSchema),
  notificationController.list,
);

notificationRoutes.patch(
  '/read-all',
  authenticate,
  validateRequest(notificationValidation.markAllReadSchema),
  notificationController.markAllRead,
);

notificationRoutes.patch(
  '/:id/read',
  authenticate,
  validateRequest(notificationValidation.markReadSchema),
  notificationController.markRead,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'get',
  path: '/notifications',
  tags: ['notifications'],
  summary:
    'Authenticated. Paginated inbox for the caller only, newest first. Uses userId+createdAt index. data.outboxEventId is omitted from the response',
  security: bearer,
  request: { query: notificationBodies.listQuery },
  responses: {
    200: { description: 'Notification rows with pagination meta' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
  },
});

registerRoute({
  method: 'patch',
  path: '/notifications/read-all',
  tags: ['notifications'],
  summary:
    'Authenticated. Mark all of the caller\'s unread notifications as read. Idempotent when none unread. Empty body only',
  security: bearer,
  request: {
    body: { required: false, content: { 'application/json': { schema: notificationBodies.emptyBody } } },
  },
  responses: {
    200: { description: '{ updatedCount }' },
    400: { description: 'Unexpected body fields' },
    401: { description: 'Not authenticated' },
  },
});

registerRoute({
  method: 'patch',
  path: '/notifications/{id}/read',
  tags: ['notifications'],
  summary:
    'Authenticated. Mark one of the caller\'s notifications as read. Idempotent if already read. Other users\' notifications look absent (404)',
  security: bearer,
  request: {
    params: notificationBodies.idParams,
    body: { required: false, content: { 'application/json': { schema: notificationBodies.emptyBody } } },
  },
  responses: {
    200: { description: 'Notification view + alreadyRead flag' },
    400: { description: 'Invalid id or unexpected body fields' },
    401: { description: 'Not authenticated' },
    404: { description: 'Notification not found (missing or not owned)' },
  },
});
