import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { okPage, registerRoute } from '../../../shared/openapi';
import { WITHDRAWAL_REQUEST_STATUS } from './withdrawalRequest.constants';
import { withdrawalBodies, withdrawalValidation } from './withdrawal.validation';
import { withdrawalController } from './withdrawal.controller';

// An in-flight key older than this is a crashed request. withTransaction retries for up to 120 s
// and one attempt may run up to MongoDB's 60 s transaction lifetime, so a commit can land ~3 min
// after the start: 5 min clears that. The unique (doctorId, idempotencyKey) index still holds if
// it is ever exceeded.
export const WITHDRAWAL_STALE_KEY_MS = 5 * 60_000;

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
  .get(
    '/withdrawals',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(withdrawalValidation.mineSchema),
    withdrawalController.mine,
  )
  .post(
    '/withdrawals',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(withdrawalValidation.requestSchema),
    requireIdempotency({ recover: withdrawalController.recoverByKey, staleAfterMs: WITHDRAWAL_STALE_KEY_MS }),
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
  responses: { 200: { description: '{ summary, earnings[], recentWithdrawals[] } with pagination in meta. Each earnings row carries patientName: the patient\'s name as the doctor\'s call history gives it (\'\' when unknown)' }, 403: { description: 'Not a doctor' } },
});
registerRoute({
  method: 'get',
  path: '/doctor/withdrawals',
  tags: ['earnings'],
  summary:
    'Doctor only. The token\'s doctor\'s own withdrawal requests, newest first (requestedAt), paged like /doctor/earnings, optional status filter. The destination is masked: a bank account number shows only its last 4 digits',
  security: bearer,
  request: { query: withdrawalBodies.mineQuery },
  responses: {
    200: okPage(
      'Withdrawal requests, newest first',
        z.object({
          id: z.string(),
          amountPaise: z.number().int().openapi({ description: 'Payout, integer paise' }),
          status: z.enum(Object.values(WITHDRAWAL_REQUEST_STATUS) as [string, ...string[]]),
          destination: z
            .union([
              z.object({ type: z.literal('bank'), accountName: z.string(), accountNumber: z.string().openapi({ description: 'Masked: only the last 4 digits' }), bankName: z.string(), ifsc: z.string() }),
              z.object({ type: z.literal('upi'), upiId: z.string() }),
            ])
            .nullable(),
          referenceNo: z.string().nullable().openapi({ description: 'Payment reference, set when paid' }),
          rejectionReason: z.string().nullable().openapi({ description: 'Set when rejected, or the system reason when cancelled' }),
          requestedAt: z.string().datetime(),
          decidedAt: z.string().datetime().nullable(),
        }),
    ),
    400: { description: 'Invalid query' },
    403: { description: 'Not a doctor' },
  },
});
registerRoute({
  method: 'post',
  path: '/doctor/withdrawals',
  tags: ['earnings'],
  summary:
    'Doctor only. Requires Idempotency-Key. The key is also stored on the request itself: a retry with the same key and body returns that request (201, its current status, header Idempotent-Replayed) even after the 24 h key record expired or the server crashed mid-request; with a different body, 409 idempotency_key_reused. A request still running answers 409 request_in_progress (for up to 5 min after a crash). Recomputes the balance on the server, then in ONE session inserts the request and claims the oldest funding earnings (filter withdrawalRequestId: null is the lock). A doctor now on retainer can withdraw what commission-mode calls earned (earnings follow the call\'s payout mode snapshot; retainer-mode calls earn nothing here); with none of it, a message (200, created false, reason retainer), not an error',
  security: bearer,
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    body: { required: true, content: { 'application/json': { schema: withdrawalBodies.requestBody } } },
  },
  responses: {
    201: { description: '{ withdrawalId, requestedPaise, amountPaise (payout), recoverySettledPaise, earningsClaimed, status }' },
    200: { description: 'Retainer doctor: { created: false, message }' },
    400: { description: 'meta.code below_minimum (amountPaise under the minimum) or insufficient_balance (more than the withdrawable balance), errorSources[0].path = "amountPaise". Other 400s (body validation, missing Idempotency-Key) carry no code' },
    409: { description: 'meta.code balance_changed: the earnings changed during the request, retry. idempotency_key_reused: this key was used with a different body (use a new key). request_in_progress: the same request is still running' },
    422: { description: 'meta.code payout_details_missing: no bank / UPI details for the chosen (or preferred) method, errorSources[0].path = "destinationType"' },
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
