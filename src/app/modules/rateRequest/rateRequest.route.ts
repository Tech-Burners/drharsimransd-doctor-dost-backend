import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { ok, okPage, registerRoute } from '../../../shared/openapi';
import { rateRequestBodies, rateRequestValidation } from './rateRequest.validation';
import { rateRequestController } from './rateRequest.controller';
import { RATE_REQUEST_DECIDED_VIA, RATE_REQUEST_STATUS } from './rateRequest.constants';

// Mounted at /doctor (the doctor's own requests) and /admin/rate-requests.
export const doctorRateRequestRoutes = Router();
export const adminRateRequestRoutes = Router();

doctorRateRequestRoutes.post(
  '/rate-requests',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(rateRequestValidation.submitSchema),
  rateRequestController.submit,
);

doctorRateRequestRoutes.get(
  '/rate-requests',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(rateRequestValidation.ownListSchema),
  rateRequestController.listOwn,
);

adminRateRequestRoutes.get(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(rateRequestValidation.adminListSchema),
  rateRequestController.adminList,
);

adminRateRequestRoutes.post(
  '/:id/approve',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(rateRequestValidation.approveSchema),
  rateRequestController.approve,
);

adminRateRequestRoutes.post(
  '/:id/reject',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(rateRequestValidation.rejectSchema),
  rateRequestController.reject,
);

// ------------------------------------------------------------------ OpenAPI
const bearer = [{ bearerAuth: [] }];
const paise = z.number().int().openapi({ description: 'Integer paise per minute' });
const RatePairSchema = z
  .object({ consultationRateDayPaise: paise, consultationRateNightPaise: paise })
  .openapi('RatePair');

export const RateRequestSchema = z
  .object({
    id: z.string(),
    status: z.enum(Object.values(RATE_REQUEST_STATUS) as [string, ...string[]]),
    requested: RatePairSchema,
    previous: RatePairSchema.nullable().openapi({ description: 'The doctor\'s rates when the request was made; null if none' }),
    approved: RatePairSchema.nullable().openapi({ description: 'What the admin approved (may be edited); null unless approved' }),
    edited: z.boolean().openapi({ description: 'true when the admin approved different values from the requested ones' }),
    decidedVia: z.enum(Object.values(RATE_REQUEST_DECIDED_VIA) as [string, ...string[]]).nullable(),
    decidedAt: z.string().datetime().nullable(),
    rejectionReason: z.string().nullable(),
    createdAt: z.string().datetime().nullable(),
  })
  .openapi('RateRequest');

const SubmittedSchema = RateRequestSchema.extend({
  replacedRequestId: z.string().nullable().openapi({ description: 'The pending request this one replaced (now superseded)' }),
}).openapi('RateRequestSubmitted');

const AdminRateRequestSchema = RateRequestSchema.extend({
  decidedBy: z.string().nullable(),
  doctor: z
    .object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      profileImage: z.string(),
      payoutMode: z.enum(['commission', 'retainer']).nullable(),
      approvalStatus: z.enum(['pending', 'approved', 'rejected', 'suspended']).nullable(),
      currentRates: RatePairSchema.nullable(),
    })
    .nullable(),
}).openapi('AdminRateRequest');

const DecidedSchema = RateRequestSchema.extend({
  doctorId: z.string(),
  rateUpdatedAt: z.string().datetime().optional().openapi({ description: 'Approve only' }),
}).openapi('RateRequestDecided');

registerRoute({
  method: 'post',
  path: '/doctor/rate-requests',
  tags: ['doctor'],
  summary:
    'Doctor only. Propose day and night consultation rates (integer paise per minute). They take effect only after an admin approves them (as submitted or edited). Replaces a pending request (the old one becomes superseded). Admins are notified in-app. Also the onboarding step for a new doctor: the admin approves the pending request with the verification',
  security: bearer,
  request: { body: { required: true, content: { 'application/json': { schema: rateRequestBodies.submitBody } } } },
  responses: {
    201: ok('The new pending request', SubmittedSchema),
    400: { description: 'Validation error (non-integer, non-positive, missing, unknown keys)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
    409: { description: 'Another request was submitted at the same moment; retry' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctor/rate-requests',
  tags: ['doctor'],
  summary: 'Doctor only. Own rate requests with status, newest first, paginated',
  security: bearer,
  request: { query: rateRequestBodies.pageQuery },
  responses: {
    200: okPage('Own rate requests', RateRequestSchema),
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/rate-requests',
  tags: ['admin'],
  summary: 'Admin only. Rate requests, pending first then newest. Filter by status and doctorId (Doctor id). Paginated',
  security: bearer,
  request: { query: rateRequestBodies.adminListQuery },
  responses: {
    200: okPage('Rate requests', AdminRateRequestSchema),
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/rate-requests/{id}/approve',
  tags: ['admin'],
  summary:
    'Admin only. Approve a pending rate request as submitted (empty body) or with edited values (both rates). One transaction: the request, the doctor\'s rates, SettingChangeLog (changedBy = admin) and the doctor\'s in-app notice. Applies to calls started afterwards; a call in progress keeps its snapshotted rate',
  security: bearer,
  request: {
    params: rateRequestBodies.idParams,
    body: { required: false, content: { 'application/json': { schema: rateRequestBodies.approveBody } } },
  },
  responses: {
    200: ok('The approved request', DecidedSchema),
    400: { description: 'Validation error (only one edited rate, non-integer, unknown keys)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Rate request or doctor not found' },
    409: { description: 'Already approved, rejected or superseded' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/rate-requests/{id}/reject',
  tags: ['admin'],
  summary:
    'Admin only. Reject a pending rate request with a reason. The doctor\'s current rates stay. The doctor is notified in-app',
  security: bearer,
  request: {
    params: rateRequestBodies.idParams,
    body: { required: true, content: { 'application/json': { schema: rateRequestBodies.rejectBody } } },
  },
  responses: {
    200: ok('The rejected request', DecidedSchema),
    400: { description: 'Validation error (reason missing or too short)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Rate request or doctor not found' },
    409: { description: 'Already approved, rejected or superseded' },
  },
});
