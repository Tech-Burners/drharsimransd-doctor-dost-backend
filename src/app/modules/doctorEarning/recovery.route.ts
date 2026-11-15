import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { recoveryController } from './recovery.controller';
import { recoveryBodies, recoveryValidation } from './recovery.validation';

export const recoveryRoutes = Router();

recoveryRoutes
  .get(
    '/',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(recoveryValidation.listSchema),
    recoveryController.listOpen,
  )
  .post(
    '/:earningId/write-off',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(recoveryValidation.writeOffSchema),
    recoveryController.writeOff,
  );

const bearer = [{ bearerAuth: [] }];
registerRoute({
  method: 'get',
  path: '/admin/recoveries',
  tags: ['admin'],
  summary: 'Admin only. Reversed earnings the doctor still owes (outstandingPaise > 0), oldest first',
  security: bearer,
  request: { query: recoveryBodies.listQuery },
  responses: { 200: { description: 'Earnings with outstandingPaise' }, 403: { description: 'Not an admin' } },
});
registerRoute({
  method: 'post',
  path: '/admin/recoveries/{earningId}/write-off',
  tags: ['admin'],
  summary:
    'Admin only. Write off what is still outstanding on one reversed earning, after the recovery period (PlatformSetting.recoveryPeriodDays). Recorded as an append-only adjustment; nothing is deleted',
  security: bearer,
  request: {
    params: recoveryBodies.writeOffParams,
    body: { required: true, content: { 'application/json': { schema: recoveryBodies.writeOffBody } } },
  },
  responses: {
    201: { description: '{ earningId, writtenOffPaise }' },
    403: { description: 'Not an admin' },
    404: { description: 'Earning not found' },
    409: { description: 'Nothing outstanding, period not configured or not over, or already written off' },
  },
});
