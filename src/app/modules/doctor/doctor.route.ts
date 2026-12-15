import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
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
  '/:id/reviews-visibility',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(doctorValidation.reviewsVisibilitySchema),
  doctorController.updateReviewsVisibility,
);

doctorPublicRoutes.get(
  '/',
  validateRequest(doctorValidation.listSchema),
  doctorController.listPublic,
);

doctorPublicRoutes.get(
  '/:id',
  validateRequest(doctorValidation.idSchema),
  doctorController.getPublicById,
);

doctorSelfRoutes.put(
  '/rates',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(doctorValidation.ratesSchema),
  doctorController.updateRates,
);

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

registerRoute({
  method: 'put',
  path: '/doctor/rates',
  tags: ['doctor'],
  summary:
    'Doctor only. Set day and night consultation rates in integer paise. Applies to new calls only; in-progress and past calls keep their snapshotted rate. Writes SettingChangeLog for each changed field',
  security: bearer,
  request: {
    body: { required: true, content: { 'application/json': { schema: doctorBodies.ratesBody } } },
  },
  responses: {
    200: { description: '{ consultationRateDayPaise, consultationRateNightPaise, rateUpdatedAt }' },
    400: { description: 'Validation error (floats, missing fields, unknown keys)' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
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
  },
});

registerRoute({
  method: 'put',
  path: '/doctor/availability',
  tags: ['doctor'],
  summary:
    'Doctor only. Go online or offline via Redis presence. Online requires phone verification, both consultation rates, and a payout destination. Uses presenceService; does not invent a second presence mechanism',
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
    403: { description: 'Not a doctor, or phone not verified' },
    404: { description: 'Doctor profile not found' },
    422: { description: 'Rates or payout destination missing' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctors',
  tags: ['doctors'],
  summary:
    'Public. Approved doctors only. Filter by specialty and online (Mongo isOnline cache). Sorted by public rating descending (a doctor whose reviews are not public sorts as unrated and returns ratingAvg/ratingCount null). Paginated',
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
    'Public doctor profile. Approved and not deleted only. Never returns PAN, bank, UPI, commission, approval internals, email or phone',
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
  'Per doctor: payoutMode, periodStartedAt, callSeconds/callMinutes (talk time of retainer calls), onlineSeconds/onlineHours (heartbeat-based online sessions), thresholds (PlatformSetting), crossed flags and thresholdNotifiedAt';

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
