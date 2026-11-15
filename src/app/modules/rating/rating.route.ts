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
    'Patient only. Rate own completed (non-free) call once. Stars 1–5. isPublic and patientDisplay use schema defaults (Q5 unconfirmed). Updates Doctor rating aggregates atomically',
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
    'Public. Paginated public non-hidden ratings for an approved doctor. Does not recompute Doctor aggregates',
  request: { params: ratingBodies.doctorIdParams, query: ratingBodies.listQuery },
  responses: {
    200: { description: 'Public ratings with pagination in meta' },
    400: { description: 'Invalid query/params' },
    404: { description: 'Doctor not found or not approved' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/ratings',
  tags: ['admin'],
  summary: 'Admin only. All ratings including private and hidden, newest first, paginated',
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
    'Admin only. Hide a rating (sets hiddenBy/Reason/At). Removes its contribution from Doctor aggregates once. Idempotent if already hidden. Q5: hide remains admin-only (unconfirmed)',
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
