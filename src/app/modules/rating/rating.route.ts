import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { ratingBodies, ratingValidation } from './rating.validation';
import { ratingController } from './rating.controller';

// Mounted at /calls -> POST /calls/:id/rating
export const callRatingRoutes = Router();
callRatingRoutes.post(
  '/:id/rating',
  authenticate,
  requireRole(USER_ROLE.PATIENT),
  validateRequest(ratingValidation.createSchema),
  ratingController.create,
);

// Mounted at /doctors -> GET /doctors/:id/ratings (register before /:id detail)
export const doctorRatingRoutes = Router();
doctorRatingRoutes.get(
  '/:id/ratings',
  validateRequest(ratingValidation.publicListSchema),
  ratingController.listPublicForDoctor,
);

// Mounted at /doctor -> GET /doctor/ratings (the doctor's own reviews)
export const doctorSelfRatingRoutes = Router();
doctorSelfRatingRoutes.get(
  '/ratings',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(ratingValidation.selfListSchema),
  ratingController.listForDoctorSelf,
);

// Mounted at /admin/ratings
export const adminRatingRoutes = Router();
adminRatingRoutes.get(
  '/',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(ratingValidation.adminListSchema),
  ratingController.listForAdmin,
);
adminRatingRoutes.post(
  '/:id/hide',
  authenticate,
  requireRole(USER_ROLE.ADMIN),
  validateRequest(ratingValidation.hideSchema),
  ratingController.hide,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'post',
  path: '/calls/{id}/rating',
  tags: ['ratings'],
  summary:
    'Patient only. Rate own completed (non-free) call once. Stars 1–5. Optional anonymous=true shows the reviewer as "Patient", otherwise first name only. No edit or delete after submit. Updates Doctor rating aggregates atomically',
  security: bearer,
  request: {
    params: ratingBodies.callIdParams,
    body: { required: true, content: { 'application/json': { schema: ratingBodies.createBody } } },
  },
  responses: {
    201: { description: 'Created rating' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a patient' },
    404: { description: 'Call not found / not yours' },
    409: { description: 'Already rated (including concurrent duplicate)' },
    422: { description: 'Not completed, or free short call' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctors/{id}/ratings',
  tags: ['ratings'],
  summary:
    'Public. Paginated non-hidden reviews for an approved doctor, ONLY when an admin has made that doctor\'s reviews public; otherwise an empty page with meta.reviewsPublic=false and meta.breakdown=null. When public, meta.breakdown is the star count { "1".."5" } over the counted ratings (the same set as the average). Reviewer shown by first name or "Patient". Optional stars (1..5, only that rating; meta.total counts the filtered set, breakdown stays over all counted ratings) and sort: newest (default), highest or lowest (ties: newest first)',
  request: { params: ratingBodies.doctorIdParams, query: ratingBodies.publicListQuery },
  responses: {
    200: { description: 'Public ratings; meta: pagination, reviewsPublic, breakdown ({ "1": n, ..., "5": n } or null while reviews are private)' },
    400: { description: 'Invalid query/params' },
    404: { description: 'Doctor not found or not approved' },
  },
});

registerRoute({
  method: 'get',
  path: '/doctor/ratings',
  tags: ['ratings'],
  summary:
    'Doctor only. Own non-hidden reviews, newest first, paginated. Always visible to the doctor whatever reviewsPublic is. meta carries reviewsPublic, ratingAvg, ratingCount and breakdown (star counts "1".."5"; always shown to the doctor)',
  security: bearer,
  request: { query: ratingBodies.listQuery },
  responses: {
    200: { description: 'Own reviews with pagination in meta' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a doctor' },
    404: { description: 'Doctor profile not found' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/ratings',
  tags: ['admin'],
  summary: 'Admin only. All ratings including private and hidden, newest first, paginated. Each row has patient { id, name } (the real name; isAnonymous says the patient asked to appear as "Patient" to the doctor and the public) and doctor { id, name }. Filters: doctorId, hidden (true / false), stars (1-5)',
  security: bearer,
  request: { query: ratingBodies.adminListQuery },
  responses: {
    200: { description: 'Ratings with pagination in meta' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});

registerRoute({
  method: 'post',
  path: '/admin/ratings/{id}/hide',
  tags: ['admin'],
  summary:
    'Admin only. Hide a rating (sets hiddenBy/Reason/At). Removes its contribution from Doctor aggregates once. Idempotent if already hidden. Only an admin can hide/remove a review (client decision)',
  security: bearer,
  request: {
    params: ratingBodies.ratingIdParams,
    body: { required: true, content: { 'application/json': { schema: ratingBodies.hideBody } } },
  },
  responses: {
    200: { description: 'Hidden (or already hidden)' },
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'Rating not found' },
  },
});
