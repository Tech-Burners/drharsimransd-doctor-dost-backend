import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { doctorVerificationBodies, doctorVerificationValidation } from './doctorVerification.validation';
import { doctorVerificationController } from './doctorVerification.controller';

// Mounted at /doctor alongside finance and self-service routes.
export const doctorVerificationRoutes = Router();

doctorVerificationRoutes.post(
  '/verification',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(doctorVerificationValidation.submitSchema),
  doctorVerificationController.submit,
);

// Mounted at /admin/verifications.
export const adminVerificationRoutes = Router();

adminVerificationRoutes.get(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorVerificationValidation.adminListSchema),
  doctorVerificationController.listForAdmin,
);

adminVerificationRoutes.post(
  '/:id/decide',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorVerificationValidation.decideSchema),
  doctorVerificationController.decide,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'post',
  path: '/doctor/verification',
  tags: ['doctor'],
  summary:
    'Doctor only. Submit a verification attempt using the certificate already on the Doctor profile. attemptNo = last + 1. Blocked while a pending attempt exists or resubmission is disallowed, and refused (409 verification_closed) while the doctor is approved or suspended. Works for the first submission and after a rejection (also after an admin reopened it). Does not change approvalStatus. Requires a verified phone (403 until POST /auth/phone/verify succeeds); approval checks it again',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: doctorVerificationBodies.submitBody } },
    },
  },
  responses: {
    201: { description: 'Created attempt { id, attemptNo, status, certificatePath, submittedAt, … }' },
    400: { description: 'Validation error (unknown body keys such as doctorId)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor, phone not verified, or resubmission disallowed' },
    404: { description: 'Doctor profile not found' },
    409: { description: 'meta.code = verification_closed: the doctor is approved or suspended, so there is nothing to submit (only an admin reopens a verification: POST /admin/doctors/{id}/reopen-verification); nothing is created. Without meta.code: a pending attempt exists, or a concurrent duplicate attemptNo' },
    422: { description: 'Doctor has no certificatePath on profile' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/verifications',
  tags: ['admin'],
  summary:
    'Admin only. Verification queue: pending first, then oldest submittedAt. Includes waitingSeconds for pending rows. Each row: certificateUrl (the certificate submitted with that attempt) and doctor { name, email, phone, phoneVerified, signatureUrl, approvedRates, pendingRateRequest (the proposed day / night rates, the GET /admin/rate-requests shape; approve it with this verification by deciding with optional edited rates), … }. Document URLs are short-lived signed URLs (documentUrlExpiresInSeconds, 300): refetch for fresh ones; null when there is no document, it was uploaded before private storage and is not yet migrated, or storage is unavailable. Optional status filter; paginated',
  security: bearer,
  request: { query: doctorVerificationBodies.adminListQuery },
  responses: {
    200: { description: 'Verification attempts with doctor summary and pagination in meta' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/verifications/{id}/decide',
  tags: ['admin'],
  summary:
    'Admin only. Approve or reject a pending verification. Approve requires phoneVerified (assertDoctorMayBeApproved). Reject requires enum reason, note, and resubmissionAllowed. Once-only; updates Doctor.approvalStatus; queues outbox notice for the doctor. Approve also settles the rates in the same transaction: the doctor\'s pending rate request (POST /doctor/rate-requests) is approved as submitted, or with the edited values in the optional `rates`; with no pending request, `rates` are set directly (audited). Without either the doctor keeps no approved rates and cannot go online. Reject leaves a pending rate request pending',
  security: bearer,
  request: {
    params: doctorVerificationBodies.idParams,
    body: {
      required: true,
      content: { 'application/json': { schema: doctorVerificationBodies.decideBody } },
    },
  },
  responses: {
    200: { description: 'Decided attempt + doctor approvalStatus + rates { consultationRateDayPaise, consultationRateNightPaise, approved, rateRequestId (the request approved with it, or null), edited }' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Verification or doctor not found / soft-deleted' },
    409: { description: 'Already decided, or approve blocked because phone not verified' },
  },
});
