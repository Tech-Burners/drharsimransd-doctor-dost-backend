import { Router } from 'express';
import { z } from 'zod';
import { authenticate, optionalAuthenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency, STALE_IDEMPOTENCY_KEY_MS } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { ok, registerRoute } from '../../../shared/openapi';
import { RateRequestSchema } from '../rateRequest/rateRequest.route';
import { doctorBodies, doctorValidation } from './doctor.validation';
import { doctorController } from './doctor.controller';

// Mounted at /doctor alongside doctorFinanceRoutes (earnings / withdrawals).
export const doctorSelfRoutes = Router();

// Mounted at /doctors — public patient-facing list and detail (no auth).
export const doctorPublicRoutes = Router();

// Mounted at /admin/doctors — admin commercial-term writes.
export const adminDoctorRoutes = Router();

adminDoctorRoutes.put(
  '/:id/payout-mode',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.payoutModeSchema),
  doctorController.updatePayoutMode,
);

adminDoctorRoutes.get(
  '/usage',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.usageListSchema),
  doctorController.listRetainerUsage,
);

adminDoctorRoutes.get(
  '/:id/usage',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.idSchema),
  doctorController.getRetainerUsage,
);

adminDoctorRoutes.put(
  '/:id/rates',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.adminRatesSchema),
  doctorController.adminUpdateRates,
);

adminDoctorRoutes.post(
  '/:id/retainer-periods/settle',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.settlePeriodSchema),
  requireIdempotency({ recover: doctorController.recoverSettleByKey, staleAfterMs: STALE_IDEMPOTENCY_KEY_MS }),
  doctorController.settleRetainerPeriod,
);

adminDoctorRoutes.get(
  '/:id/retainer-periods',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.periodListSchema),
  doctorController.listRetainerPeriods,
);

adminDoctorRoutes.put(
  '/:id/reviews-visibility',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.reviewsVisibilitySchema),
  doctorController.updateReviewsVisibility,
);

adminDoctorRoutes.post(
  '/:id/suspend',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.suspendSchema),
  doctorController.suspend,
);

adminDoctorRoutes.post(
  '/:id/unsuspend',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.unsuspendSchema),
  doctorController.unsuspend,
);

adminDoctorRoutes.patch(
  '/:id/identity',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.identitySchema),
  doctorController.updateIdentity,
);

adminDoctorRoutes.post(
  '/:id/reopen-verification',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.reopenVerificationSchema),
  doctorController.reopenVerification,
);

// Last, so /usage is never read as an id.
adminDoctorRoutes.get(
  '/:id',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.idSchema),
  doctorController.getForAdmin,
);

registerRoute({
  method: 'get',
  path: '/admin/doctors/{id}',
  tags: ['admin'],
  summary:
    'Admin only, read only. One doctor (by doctor id): the GET /admin/doctors row fields, plus rates { day, night, approved, pendingRequest }, the latest verification, callsEnded (completed or ended for low balance), and profile (the GET /doctor/me profile shape: bank account number masked, certificateUrl / signatureUrl short-lived signed URLs)',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: { description: 'The doctor' },
    400: { description: 'Invalid id' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
  },
});

// Public. A signed-in patient's token (optional) only adds isFavourite; it protects nothing.
doctorPublicRoutes.get(
  '/',
  optionalAuthenticate,
  validateRequest(doctorValidation.listSchema),
  doctorController.listPublic,
);

doctorPublicRoutes.get(
  '/:id',
  optionalAuthenticate,
  validateRequest(doctorValidation.idSchema),
  doctorController.getPublicById,
);

doctorSelfRoutes.get('/me', authenticate, requireRole(USER_ROLE.DOCTOR), doctorController.getMe);
doctorSelfRoutes.get(
  '/earnings/monthly',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(doctorValidation.monthlyEarningsSchema),
  doctorController.getMonthlyEarnings,
);

// Retired as a write (client decision 2026-12-15): always 403 pointing at POST /doctor/rate-requests.
// No body validation, so any old client gets the same clear answer.
doctorSelfRoutes.put('/rates', authenticate, requireRole(USER_ROLE.DOCTOR), doctorController.updateRates);

doctorSelfRoutes.put(
  '/profile',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(doctorValidation.profileSchema),
  doctorController.updateProfile,
);

doctorSelfRoutes.put(
  '/availability',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(doctorValidation.availabilitySchema),
  doctorController.setAvailability,
);

const bearer = [{ bearerAuth: [] }];

const paise = z.number().int().openapi({ description: 'Integer paise' });
const DoctorOwnProfileSchema = z.object({
  bio: z.string(),
  qualification: z.string(),
  specialty: z.string().nullable(),
  registrationNumber: z.string(),
  medicalCouncil: z.string(),
  experienceYears: z.number().int(),
  languagesSpoken: z.array(z.string()),
  conditionsTreated: z.array(z.string()),
  isAvailableForUrgentCalls: z.boolean(),
  preferredPayout: z.enum(['bank', 'upi']).nullable(),
  bankAccountName: z.string().nullable(),
  bankAccountNumber: z.string().nullable().openapi({ description: 'Masked, last 4 digits only' }),
  bankName: z.string().nullable(),
  bankIfsc: z.string().nullable(),
  upiId: z.string().nullable(),
  certificatePath: z.string().openapi({ description: 'Storage key of the private certificate (not a URL). Empty when none' }),
  signaturePath: z.string().openapi({ description: 'Storage key of the private signature (not a URL). Empty when none' }),
  certificateUrl: z.string().nullable().openapi({ description: 'Short-lived signed URL of the certificate. null when none, not yet migrated from the old public folder, or storage unavailable' }),
  signatureUrl: z.string().nullable().openapi({ description: 'Short-lived signed URL of the signature, same rules' }),
  documentUrlExpiresInSeconds: z.number().int().openapi({ description: 'Lifetime of the two URLs (300). Fetch the profile again for fresh ones' }),
});
export const DoctorMeSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    phoneVerified: z.boolean(),
    emailVerified: z.boolean(),
    profileImage: z.string().nullable(),
    gender: z.enum(['male', 'female', 'other']).nullable(),
    dateOfBirth: z.string().datetime().nullable(),
    profile: DoctorOwnProfileSchema,
    rates: z.object({
      consultationRateDayPaise: paise.nullable(),
      consultationRateNightPaise: paise.nullable(),
      rateUpdatedAt: z.string().datetime().nullable(),
      approved: z.boolean().openapi({ description: 'true when both rates are set. Rates are written only by an admin, so these are the approved rates' }),
      pendingRequest: RateRequestSchema.nullable().openapi({ description: 'The doctor\'s rate request awaiting the admin, if any' }),
    }).openapi({ description: 'Current approved rates (null until an admin approves them) and any pending request' }),
    payoutMode: z.enum(['commission', 'retainer']),
    approvalStatus: z.enum(['pending', 'approved', 'rejected', 'suspended']),
    verification: z
      .object({
        status: z.enum(['none', 'pending', 'approved', 'rejected']).openapi({
          description: 'Of the latest attempt. none: nothing submitted yet. A doctor approved without any attempt on file reads as approved',
        }),
        attemptNo: z.number().int().nullable(),
        submittedAt: z.string().datetime().nullable(),
        decidedAt: z.string().datetime().nullable().openapi({ description: 'When an admin approved or rejected the latest attempt' }),
        rejectionReason: z
          .enum(['illegible_document', 'details_mismatch', 'invalid_registration', 'expired_registration', 'other'])
          .nullable()
          .openapi({ description: 'Only when status is rejected' }),
        rejectionNote: z.string().nullable().openapi({ description: 'The admin\'s note, only when rejected' }),
        resubmissionAllowed: z.boolean().nullable().openapi({ description: 'Only when rejected: whether the doctor may reapply' }),
      })
      .openapi({ description: 'Verification status (decision 17: attempts are a history; this is the latest)' }),
    lockedFields: z
      .array(z.enum(['name', 'registrationNumber', 'medicalCouncil', 'specialty', 'qualification', 'certificates', 'signature']))
      .openapi({ description: 'Verified fields the app shows read-only: all seven while verification is pending or approved, or while suspended; [] before the first submission and after a rejection. A change is refused with 409 verified_field_locked; an admin changes them with PATCH /admin/doctors/{id}/identity' }),
    suspended: z.boolean().openapi({ description: 'true when approvalStatus is suspended' }),
    suspension: z
      .object({ suspendedAt: z.string().datetime().nullable(), reason: z.string().nullable() })
      .nullable()
      .openapi({ description: 'While suspended: when and why (POST /admin/doctors/{id}/suspend). null otherwise. A suspended doctor can sign in, see history and earnings, submit pending prescriptions and withdraw, but cannot go online' }),
    retainerUsage: z
      .object({
        periodStartedAt: z.string().datetime().nullable().openapi({ description: 'Start of the current settlement period (the switch to retainer, then the last settle)' }),
        callSeconds: z.number().int().openapi({ description: 'Talk time of the period, retainer-mode calls, free short calls included' }),
        callMinutes: z.number().int().openapi({ description: 'floor(callSeconds / 60)' }),
        onlineSeconds: z.number().int(),
        onlineHours: z.number().openapi({ description: 'onlineSeconds in hours, rounded down to 2 decimals' }),
      })
      .nullable()
      .openapi({ description: 'While on retainer: the current settlement period, computed like GET /admin/doctors/{id}/usage. null on commission. No thresholds or admin notes' }),
    isOnline: z.boolean(),
    ratingAvg: z.number(),
    ratingCount: z.number().int(),
    reviewsPublic: z.boolean(),
    today: z.object({
      date: z.string().openapi({ description: 'IST calendar day, yyyy-MM-dd' }),
      calls: z.number().int().openapi({ description: 'Completed or low-balance-ended calls that ended today' }),
      billedMinutes: z.number().int(),
      talkSeconds: z.number().int(),
      earningsPaise: paise
        .nullable()
        .openapi({ description: 'Net of today\'s held, released or withdrawn earnings. null only while the doctor is on retainer AND no commission-mode call earned in the period (earnings follow each call\'s payout mode snapshot)' }),
    }),
  })
  .openapi('DoctorMe');

registerRoute({
  method: 'get',
  path: '/doctor/me',
  tags: ['doctor'],
  summary:
    'Doctor only. Home-screen view: account, profile, rates, payout mode, approval status, phone verification, presence, rating, and today\'s (IST) calls, minutes and earnings',
  security: bearer,
  responses: {
    200: ok('The doctor\'s own view', DoctorMeSchema),
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
  },
});

registerRoute({
  method: 'put',
  path: '/doctor/rates',
  tags: ['doctor'],
  deprecated: true,
  summary:
    'Retired. Doctors no longer set their own rates: the admin approves every rate (client decision 2026-12-15). Always answers 403 with a message pointing to POST /doctor/rate-requests; nothing changes',
  security: bearer,
  responses: {
    401: { description: 'Not authenticated' },
    403: { description: 'Always: propose rates with POST /doctor/rate-requests (or not a doctor)' },
    404: { description: 'Doctor profile not found' },
  },
});

registerRoute({
  method: 'put',
  path: '/doctor/profile',
  tags: ['doctor'],
  summary:
    'Doctor only. Partial update of self-service profile and payout destination fields. Strict body: system fields (approval, ratings, commission, payoutMode, isOnline, rates, pan, media paths) are rejected. Bank account number is masked in the response',
  security: bearer,
  request: {
    body: { required: true, content: { 'application/json': { schema: doctorBodies.profileBody } } },
  },
  responses: {
    200: { description: 'Updated own profile view (masked bank account number; no pan)' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
    409: { description: 'meta.code = verified_field_locked: a doctor tried to change a verified field (name, registrationNumber, medicalCouncil, specialty, qualification, certificates, signature) while verification is pending or approved, or while suspended. One errorSources entry per field (path = field name). Nothing is saved. The same value sent again is not a change' },
  },
});

registerRoute({
  method: 'put',
  path: '/doctor/availability',
  tags: ['doctor'],
  summary:
    'Doctor only. Go online or offline via Redis presence. Online requires phone verification, admin-approved consultation rates and the current recording consent; not a payout destination (asked for at withdrawal). Uses presenceService; does not invent a second presence mechanism',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: doctorBodies.availabilityBody } },
    },
  },
  responses: {
    200: { description: '{ isOnline } from Redis after the change' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Cannot go online. meta.code: account_inactive, suspended, phone_not_verified, not_approved, or consent_required (also meta.errorSources[0].path = "recordingConsent")' },
    404: { description: 'Doctor profile not found' },
    422: { description: 'Rates not approved yet (meta.code = rates_not_approved)' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctor/earnings/monthly',
  tags: ['earnings'],
  summary:
    'Doctor only. The last months (default 12, 1..24) IST calendar months, oldest first, current month included so far: calls that ended in the month (completed or ended for low balance, free short calls included), their billed minutes and talk time, and net earnings (held, released or withdrawn rows created in the month). Earnings follow each call\'s payout mode snapshot: commission-mode calls keep counting after a switch to retainer. netEarningsPaise is null only for a month with no commission-mode earning while the doctor is on retainer',
  security: [{ bearerAuth: [] }],
  request: { query: doctorBodies.monthlyEarningsQuery },
  responses: {
    200: ok(
      'Monthly earnings',
      z.object({
        payoutMode: z.enum(['commission', 'retainer']),
        timezone: z.literal('Asia/Kolkata'),
        months: z.array(
          z.object({
            month: z.string().openapi({ example: '2026-12', description: 'IST calendar month, yyyy-MM' }),
            calls: z.number().int(),
            billedMinutes: z.number().int(),
            talkSeconds: z.number().int(),
            netEarningsPaise: z.number().int().nullable().openapi({ description: 'Integer paise. null only while the doctor is on retainer AND no commission-mode call earned in the period (earnings follow each call\'s payout mode snapshot)' }),
          }),
        ),
      }),
    ),
    400: { description: 'Invalid months' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctors',
  tags: ['doctors'],
  summary:
    'Public. Approved doctors only (a suspended doctor is hidden). Filter by search (case-insensitive text in the doctor\'s name or specialty, e.g. "rahman" or "physician"; combines with the other filters), specialty and online (Mongo isOnline cache). Each card has consultationsCount: charged calls that ended (completed or ended for low balance; free short calls, missed, rejected and failed calls excluded). Sorted by public rating descending (a doctor whose reviews are not public sorts as unrated and returns ratingAvg/ratingCount null). Paginated. Optional bearer token: for a signed-in patient each card\'s isFavourite says whether they favourited the doctor; false otherwise',
  request: { query: doctorBodies.listQuery },
  responses: {
    200: { description: 'Public doctor cards with pagination in meta' },
    400: { description: 'Invalid query (unknown keys, bad specialty, bad online, bad page/limit)' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctors/{id}',
  tags: ['doctors'],
  summary:
    'Public doctor profile. Approved and not deleted only (suspended: 404). Never returns PAN, bank, UPI, commission, approval internals, email or phone. consultationsCount: charged calls that ended (as on GET /doctors). Optional bearer token: isFavourite for a signed-in patient, false otherwise',
  request: { params: doctorBodies.idParams },
  responses: {
    200: { description: 'Public doctor card' },
    400: { description: 'Invalid id format' },
    404: { description: 'Missing, unapproved, or deleted' },
  },
});

registerRoute({
  method: 'put',
  path: '/admin/doctors/{id}/payout-mode',
  tags: ['admin'],
  summary:
    'Admin only. Set Doctor.payoutMode to commission or retainer. Future calls only (no rewrite of existing earnings/withdrawals). Writes SettingChangeLog when the value changes',
  security: bearer,
  request: {
    params: doctorBodies.idParams,
    body: { required: true, content: { 'application/json': { schema: doctorBodies.payoutModeBody } } },
  },
  responses: {
    200: { description: '{ id, payoutMode }' },
    400: { description: 'Validation error (invalid mode, unknown keys, client ids)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor missing or soft-deleted' },
  },
});

registerRoute({
  method: 'patch',
  path: '/admin/doctors/{id}/identity',
  tags: ['admin'],
  summary:
    "Admin only. Change a doctor's verified identity: name, registrationNumber, medicalCouncil, specialty, qualification (at least one) with a required reason. In ONE session: the new values, one SettingChangeLog row per changed field (oldValue, newValue, changedBy = admin, reason) and the doctor's in-app notice. A field sent with its current value is ignored. Submitted prescriptions keep their doctor snapshot and PDF. Certificates and the signature are not edited here",
  security: bearer,
  request: { params: doctorBodies.idParams, body: { required: true, content: { 'application/json': { schema: doctorBodies.identityBody } } } },
  responses: {
    200: ok(
      'Updated',
      z.object({
        id: z.string(),
        changes: z.array(z.object({ field: z.string(), oldValue: z.unknown(), newValue: z.unknown() })),
        reason: z.string(),
        changedBy: z.string(),
        changedAt: z.string().datetime(),
      }),
    ),
    400: { description: 'Validation failed, or every value equals the current one' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/doctors/{id}/reopen-verification',
  tags: ['admin'],
  summary:
    "Admin only. Reopen an APPROVED doctor's verification (e.g. a certificate or signature must change), with a required reason. In ONE session: approvalStatus approved -> rejected, the latest attempt -> rejected with resubmissionAllowed true and the reason as rejectionNote (rejectionReason 'other'; its earlier decision is kept on the attempt), a SettingChangeLog row (reason) and the doctor's in-app notice (data.kind verification_reopened; socket event doctor:verification_reopened). The doctor is taken offline at once, cannot go online and gets no new calls until a new attempt (POST /doctor/verification) is approved; the verified fields unlock. A ringing or active call finishes and is billed normally; prescriptions still due, earnings and withdrawals are not affected. Two admins at once: exactly one succeeds",
  security: bearer,
  request: { params: doctorBodies.idParams, body: { required: true, content: { 'application/json': { schema: doctorBodies.reopenVerificationBody } } } },
  responses: {
    200: ok(
      'Reopened',
      z.object({
        id: z.string(),
        approvalStatus: z.literal('rejected'),
        verificationId: z.string().nullable().openapi({ description: 'The attempt now marked rejected; null for a doctor approved without any attempt on file' }),
        resubmissionAllowed: z.literal(true),
        reason: z.string(),
        reopenedBy: z.string(),
        reopenedAt: z.string().datetime(),
        wentOffline: z.boolean().openapi({ description: 'false if presence could not be cleared now (it then expires within the presence TTL)' }),
      }),
    ),
    400: { description: 'Validation failed (reason missing or shorter than 3 characters)' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
    409: { description: 'meta.code = not_approved: the doctor is not approved (pending, rejected, suspended, or another admin reopened it first). meta.code = verification_pending: an attempt is waiting for review; decide it instead. Nothing changes' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/doctors/{id}/suspend',
  tags: ['admin'],
  summary:
    'Admin only. Suspend a doctor: approvalStatus becomes suspended, with the date, reason and admin recorded, the change audited in SettingChangeLog and the doctor notified in-app (and by the socket event doctor:suspended). Taken offline at once; hidden from patients; no new calls; an active call finishes. The doctor can still sign in, see history, prescriptions and earnings, submit pending prescriptions and withdraw. Not the same as blocking the user (PATCH user status), which stops sign-in altogether',
  security: bearer,
  request: { params: doctorBodies.idParams, body: { required: true, content: { 'application/json': { schema: doctorBodies.suspendBody } } } },
  responses: {
    200: ok(
      'Suspended',
      z.object({
        id: z.string(),
        approvalStatus: z.literal('suspended'),
        previousApprovalStatus: z.enum(['pending', 'approved', 'rejected']),
        suspension: z.object({ suspendedAt: z.string().datetime(), reason: z.string(), suspendedBy: z.string() }),
        wentOffline: z.boolean().openapi({ description: 'false if presence could not be cleared now (it then expires within the presence TTL)' }),
      }),
    ),
    404: { description: 'Doctor not found' },
    409: { description: 'Already suspended' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/doctors/{id}/unsuspend',
  tags: ['admin'],
  summary:
    'Admin only. Lift a suspension: the approval status from before the suspension is restored (normally approved), audited in SettingChangeLog with the optional note, and the doctor notified in-app (socket event doctor:unsuspended). The doctor is not put online; they go online themselves',
  security: bearer,
  request: { params: doctorBodies.idParams, body: { required: false, content: { 'application/json': { schema: doctorBodies.unsuspendBody } } } },
  responses: {
    200: ok(
      'Suspension lifted',
      z.object({
        id: z.string(),
        approvalStatus: z.enum(['pending', 'approved', 'rejected']),
        unsuspendedAt: z.string().datetime(),
        note: z.string().nullable(),
        wasSuspended: z.object({ reason: z.string(), suspendedAt: z.string().datetime() }).nullable(),
      }),
    ),
    404: { description: 'Doctor not found' },
    409: { description: 'Not suspended' },
  },
});

registerRoute({
  method: 'put',
  path: '/admin/doctors/{id}/reviews-visibility',
  tags: ['admin'],
  summary:
    'Admin only. Make this doctor\'s reviews (and rating average) visible to patients, or private again. Reviews are private to the doctor and admin by default; intended to be opened after ~50 reviews. Writes SettingChangeLog when the value changes',
  security: bearer,
  request: {
    params: doctorBodies.idParams,
    body: { required: true, content: { 'application/json': { schema: doctorBodies.reviewsVisibilityBody } } },
  },
  responses: {
    200: { description: '{ id, reviewsPublic, ratingCount }' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor missing or soft-deleted' },
  },
});

const usageDescription =
  'Per doctor: payoutMode; the CURRENT settlement period at the top level (periodStartedAt, callSeconds/callMinutes = talk time of retainer calls incl. free short calls, onlineSeconds/onlineHours = heartbeat-based online sessions, crossed flags, thresholdNotifiedAt); lifetime { callSeconds, callMinutes, onlineSeconds, onlineHours, settledPeriods, amountPaidPaise } = settled periods + current; lastOnlineAt, isOnlineNow, inactivityNotifiedAt; thresholds { callMinutes, onlineHours, inactivityDays } from PlatformSetting. Counters never reset automatically; only a settle starts a new period';

registerRoute({
  method: 'put',
  path: '/admin/doctors/{id}/rates',
  tags: ['admin'],
  summary:
    'Admin only. Set any doctor\'s day and night consultation rates directly, retainer or commission (the admin controls all rates; doctors propose through POST /doctor/rate-requests). Applies to calls started afterwards; in-progress and past calls keep their snapshotted rate. A pending rate request of the doctor is left for the admin to decide. Writes SettingChangeLog (changedBy = admin) for each changed field',
  security: bearer,
  request: {
    params: doctorBodies.idParams,
    body: { required: true, content: { 'application/json': { schema: doctorBodies.ratesBody } } },
  },
  responses: {
    200: { description: '{ id, consultationRateDayPaise, consultationRateNightPaise, rateUpdatedAt, changed }' },
    400: { description: 'Validation error (non-integer, non-positive, unknown keys)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/doctors/{id}/retainer-periods/settle',
  tags: ['admin'],
  summary:
    'Admin only. Record an off-app payment to a RETAINER doctor and close the current period atomically: a RetainerPeriod snapshot (period start/end, callSeconds, onlineSeconds, amountPaidPaise, paidAt, note), the counters restart at zero with a new period starting now (threshold notice re-armed), SettingChangeLog audit. amountPaidPaise is only a record; no money moves in the app. Requires Idempotency-Key; the key and body hash are also stored on the period: a retry with the same key and body returns that period (201, header Idempotent-Replayed) even after the 24 h key record expired or the server crashed mid-request; with a different body, 409 idempotency_key_reused; still running, 409 request_in_progress (up to 5 min after a crash). Optional periodStartedAt (the usage periodStartedAt the admin is settling): when that period is no longer the current one, 409 period_changed and nothing is settled, so a retry with a NEW key cannot settle the next period by mistake',
  security: bearer,
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    params: doctorBodies.idParams,
    body: { required: true, content: { 'application/json': { schema: doctorBodies.settlePeriodBody } } },
  },
  responses: {
    201: { description: 'The settled period' },
    400: { description: 'Validation error (amount not positive integer paise, paidAt in the future, unknown keys) or missing Idempotency-Key' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
    409: { description: 'Doctor not on retainer; nothing to settle (empty period); period already settled; meta.code period_changed (periodStartedAt is not the current period); meta.code idempotency_key_reused / request_in_progress' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/doctors/{id}/retainer-periods',
  tags: ['admin'],
  summary: 'Admin only. Settled retainer periods of one doctor, newest first, with pagination in meta',
  security: bearer,
  request: { params: doctorBodies.idParams, query: doctorBodies.pageQuery },
  responses: {
    200: { description: 'Settled periods' },
    400: { description: 'Invalid id or query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/doctors/usage',
  tags: ['admin'],
  summary: `Admin only. Retainer usage list, retainer doctors by default (payoutMode=retainer|commission|all). ${usageDescription}`,
  security: bearer,
  request: { query: doctorBodies.usageListQuery },
  responses: {
    200: { description: 'Usage rows with pagination in meta' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/doctors/{id}/usage',
  tags: ['admin'],
  summary: `Admin only. One doctor's retainer usage (any mode; a commission doctor shows the totals carried from earlier retainer periods). ${usageDescription}`,
  security: bearer,
  request: { params: doctorBodies.idParams },
  responses: {
    200: { description: 'Usage' },
    400: { description: 'Invalid id' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Doctor not found' },
  },
});
