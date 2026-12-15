import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { findingBodies, findingValidation } from './finding.validation';
import { findingController } from './finding.controller';

// Mounted at /admin. Admin only, read-only: the findings the alert emails link to, and the
// history of alert digests (Task 9.11).
export const adminFindingRoutes = Router();
const admin = [authenticate, requireRole(USER_ROLE.ADMIN)];

adminFindingRoutes.get('/findings', ...admin, validateRequest(findingValidation.listSchema), findingController.list);
adminFindingRoutes.get('/findings/:id', ...admin, validateRequest(findingValidation.idSchema), findingController.getOne);
adminFindingRoutes.get('/alert-digests', ...admin, validateRequest(findingValidation.digestListSchema), findingController.digests);

const bearer = [{ bearerAuth: [] }];
const authErrors = { 401: { description: 'Not authenticated' }, 403: { description: 'Not an admin' } };

registerRoute({
  method: 'get',
  path: '/admin/findings',
  tags: ['admin'],
  summary:
    'Admin only. Reconciliation and system findings, newest first. Filters: severity, checkName, resolved, alerted (emailed), from / to on runAt. Each row carries alertedAt, alertDigestId, alertAttempts, lastAlertError, notifiedAt and, for a condition (e.g. razorpay_api_unavailable), conditionKey / occurrences / lastSeenAt',
  security: bearer,
  request: { query: findingBodies.findingListQuery },
  responses: { 200: { description: 'Findings with pagination in meta' }, 400: { description: 'Invalid query' }, ...authErrors },
});

registerRoute({
  method: 'get',
  path: '/admin/findings/{id}',
  tags: ['admin'],
  summary: 'Admin only. One finding (the alert email links here by id)',
  security: bearer,
  request: { params: findingBodies.findingIdParams },
  responses: { 200: { description: 'The finding' }, 400: { description: 'Invalid id' }, 404: { description: 'Not found' }, ...authErrors },
});

registerRoute({
  method: 'get',
  path: '/admin/alert-digests',
  tags: ['admin'],
  summary:
    'Admin only. History of alert runs, newest first: the findings each digest emailed and notified, counts by severity, recipients, mode (smtp | log), emailStatus (sent | logged | failed | none), emailError, deferred (left for the next run)',
  security: bearer,
  request: { query: findingBodies.digestListQuery },
  responses: { 200: { description: 'Digests with pagination in meta' }, 400: { description: 'Invalid query' }, ...authErrors },
});
