import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { registerRoute } from '../../../shared/openapi';
import { notificationBodies, notificationValidation } from './notification.validation';
import { notificationController } from './notification.controller';

// Mounted at /notifications alongside notificationSettingRoutes (/settings).
// Order: list → unread-count → read-all → :id/read so no literal segment is captured as an id.
export const notificationRoutes = Router();

notificationRoutes.get(
  '/',
  authenticate,
  validateRequest(notificationValidation.listSchema),
  notificationController.list,
);

notificationRoutes.get('/unread-count', authenticate, notificationController.unreadCount);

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
    'Authenticated. Paginated inbox for the caller only, newest first. Uses userId+createdAt index. data.outboxEventId is omitted from the response. meta.unreadCount is the caller\'s total unread, independent of the page. data.kind tells the app what a row is about, e.g. prescription_submitted (patient, type prescription, data.callId), call_missed (doctor, type call, data.callId), verification_reopened (doctor, type verification, data.reason, data.resubmissionAllowed). A type turned off in the notification settings is not created',
  security: bearer,
  request: { query: notificationBodies.listQuery },
  responses: {
    200: { description: 'Notification rows. meta = { page, limit, total, totalPage, unreadCount }' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
  },
});

registerRoute({
  method: 'get',
  path: '/notifications/unread-count',
  tags: ['notifications'],
  summary: 'Authenticated. The caller\'s unread notification total, for a badge. Cheap enough to poll',
  security: bearer,
  responses: {
    200: { description: '{ unreadCount }' },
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
