import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { z } from 'zod';
import { ok, registerRoute } from '../../../shared/openapi';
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
  .get(
    '/waived',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(recoveryValidation.waivedSchema),
    recoveryController.listWaived,
  )
  .post(
    '/:earningId/write-off',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(recoveryValidation.writeOffSchema),
    recoveryController.writeOff,
  )
  .post(
    '/:earningId/clawback',
    authenticate,
    requireRole(USER_ROLE.ADMIN),
    validateRequest(recoveryValidation.clawbackSchema),
    recoveryController.clawback,
  );

const bearer = [{ bearerAuth: [] }];
registerRoute({
  method: 'get',
  path: '/admin/recoveries',
  tags: ['admin'],
  summary:
    'Admin only. Reversed earnings the doctor still owes (outstandingPaise > 0), oldest reversal first. Only open rows are counted and paged (server side). Optional doctorId',
  security: bearer,
  request: { query: recoveryBodies.listOpenQuery },
  responses: {
    200: {
      description:
        'Earning rows (the DoctorEarning document) plus outstandingPaise and doctor { id, userId, name, email }; meta { page, limit, total, totalPage }',
    },
    400: { description: 'Invalid query' },
    403: { description: 'Not an admin' },
  },
});
registerRoute({
  method: 'get',
  path: '/admin/recoveries/waived',
  tags: ['admin'],
  summary:
    'Admin only. Earnings whose refund came after the recovery period and was absorbed by the platform (decision 32): the candidates for POST /admin/recoveries/{earningId}/clawback. status: clawable (default; still released or withdrawn), clawed_back (reversed by a clawback), all. Optional doctorId. Newest waiver first; paginated',
  security: bearer,
  request: { query: recoveryBodies.waivedQuery },
  responses: {
    200: { description: 'Rows { earningId, callId, status, clawable, grossPaise, netPaise, clawbackWaivedAt, reversedAt, recoveryPaise, outstandingPaise, doctor { id, userId, name, email } }, meta { page, limit, total, totalPage }' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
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
registerRoute({
  method: 'post',
  path: '/admin/recoveries/{earningId}/clawback',
  tags: ['admin'],
  summary:
    'Admin only. Manual clawback, for fraud or a technical error, of an earning whose refund came after the recovery period (and so was not reversed). Reverses the whole net earning now: a pending withdrawal is reduced, money already paid out becomes a recovery. One transaction; append-only adjustments record the admin, reason and note; the doctor is notified. No amount is accepted. At most once per earning',
  security: bearer,
  request: {
    params: recoveryBodies.writeOffParams,
    body: { required: true, content: { 'application/json': { schema: recoveryBodies.clawbackBody } } },
  },
  responses: {
    201: ok(
      'The earning outcome (integer paise throughout)',
      z.object({
        callId: z.string(),
        action: z.string().openapi({ description: 'reversed for a clawback' }),
        earningId: z.string().nullable(),
        earningNetPaise: z.number().int(),
        reversedPaise: z.number().int().openapi({ description: 'Net removed from what the doctor can be paid' }),
        recoveredNowPaise: z.number().int().openapi({ description: 'Part absorbed from money not yet paid out (a pending withdrawal or unclaimed earnings)' }),
        newRecoveryPaise: z.number().int().openapi({ description: 'Part already paid out: the doctor owes this back' }),
        totalOutstandingRecoveryPaise: z.number().int().openapi({ description: 'Everything the doctor still owes after this clawback' }),
        withdrawalRequestId: z.string().nullable().openapi({ description: 'The pending withdrawal request that funded from this earning, if any' }),
        withdrawalRequestReducedByPaise: z.number().int().openapi({ description: 'How much that pending request was reduced (0 if none)' }),
        withdrawalRequestCancelled: z.boolean().openapi({ description: 'True when the reduction brought the request to zero: it is now cancelled' }),
      }),
    ),
    400: { description: 'Validation error (reason must be fraud or technical_error; note required)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Earning not found' },
    409: { description: 'Refund was not waived for this earning, or already clawed back' },
  },
});
