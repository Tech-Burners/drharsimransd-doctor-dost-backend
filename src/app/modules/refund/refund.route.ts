import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { refundController } from './refund.controller';
import { refundBodies, refundValidation } from './refund.validation';

export const refundRoutes = Router();

refundRoutes.post(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(refundValidation.refundSchema),
  refundController.refundCall,
);

registerRoute({
  method: 'post',
  path: '/admin/refunds',
  tags: ['admin'],
  summary:
    'Admin only. Refund the charge recorded for a call. Appends a refund entry; the original charge is untouched. No amount is accepted',
  security: [{ bearerAuth: [] }],
  request: { body: { required: true, content: { 'application/json': { schema: refundBodies.refundBody } } } },
  responses: {
    201: { description: '{ refundEntryId, callId, amountPaise, balanceAfterPaise }' },
    403: { description: 'Not an admin' },
    404: { description: 'Call not found' },
    409: { description: 'No charge to refund, or already refunded' },
  },
});
