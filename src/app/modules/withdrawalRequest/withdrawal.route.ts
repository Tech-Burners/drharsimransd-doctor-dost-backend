import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { withdrawalBodies, withdrawalValidation } from './withdrawal.validation';
import { withdrawalController } from './withdrawal.controller';

// ---- mounted at /doctor -------------------------------------------------------------------------
export const doctorFinanceRoutes = Router();

doctorFinanceRoutes
  .get(
    '/earnings',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(withdrawalValidation.earningsSchema),
    withdrawalController.earnings,
  )
  .post(
    '/withdrawals',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(withdrawalValidation.requestSchema),
    requireIdempotency(),
    withdrawalController.request,
  );

// ---- mounted at /admin/withdrawals --------------------------------------------------------------
export const adminWithdrawalRoutes = Router();

adminWithdrawalRoutes
  .get(
    '/',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(withdrawalValidation.adminListSchema),
    withdrawalController.list,
  )
  .post(
    '/:id/decide',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(withdrawalValidation.decideSchema),
    withdrawalController.decide,
  );

// ---- OpenAPI ------------------------------------------------------------------------------------
const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'get',
  path: '/doctor/earnings',
  tags: ['earnings'],
  summary:
    'Doctor only. Earnings by status (held, released, forfeited, reversed, withdrawn) and what is withdrawable: released, unclaimed net earnings minus what is still owed after refunds',
  security: bearer,
  request: { query: withdrawalBodies.earningsQuery },
  responses: { 200: { description: '{ summary, earnings[], recentWithdrawals[] } with pagination in meta' }, 403: { description: 'Not a doctor' } },
});
registerRoute({
  method: 'post',
  path: '/doctor/withdrawals',
  tags: ['earnings'],
  summary:
    'Doctor only. Requires Idempotency-Key. Recomputes the balance on the server, then in ONE session inserts the request and claims the oldest funding earnings (filter withdrawalRequestId: null is the lock). A doctor now on retainer can withdraw what commission-mode calls earned (earnings follow the call\'s payout mode snapshot; retainer-mode calls earn nothing here); with none of it, a message (200, created false, reason retainer), not an error',
  security: bearer,
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    body: { required: true, content: { 'application/json': { schema: withdrawalBodies.requestBody } } },
  },
  responses: {
    201: { description: '{ withdrawalId, requestedPaise, amountPaise (payout), recoverySettledPaise, earningsClaimed, status }' },
    200: { description: 'Retainer doctor: { created: false, message }' },
    400: { description: 'Below the minimum or above the available balance' },
    409: { description: 'Earnings changed during the request (retry)' },
    422: { description: 'No payout destination on the profile' },
  },
});
registerRoute({
  method: 'get',
  path: '/admin/withdrawals',
  tags: ['admin'],
  summary: 'Admin only. The withdrawal queue, pending first, oldest first. Includes the full payout destination, and doctor { id, userId, name, email, phone, profileImage, payoutMode } (doctorId keeps its { _id, userId } shape). Filters: status, doctorId, from / to on requestedAt (ISO dates, inclusive)',
  security: bearer,
  request: { query: withdrawalBodies.adminListQuery },
  responses: { 200: { description: 'Withdrawal requests with pagination in meta' }, 403: { description: 'Not an admin' } },
});
registerRoute({
  method: 'post',
  path: '/admin/withdrawals/{id}/decide',
  tags: ['admin'],
  summary:
    'Admin only. paid (needs referenceNo): the funding earnings become withdrawn. rejected (needs reason): the claim is cleared from the earnings and any debt the request had settled is owed again',
  security: bearer,
  request: { params: withdrawalBodies.idParams, body: { required: true, content: { 'application/json': { schema: withdrawalBodies.decideBody } } } },
  responses: {
    200: { description: '{ withdrawalId, status, amountPaise, earningsUpdated, debtReopenedPaise }' },
    404: { description: 'Not found' },
    409: { description: 'Already decided (including cancelled by a refund)' },
  },
});
