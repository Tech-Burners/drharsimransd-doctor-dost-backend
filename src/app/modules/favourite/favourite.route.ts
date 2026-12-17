import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { favouriteBodies, favouriteValidation } from './favourite.validation';
import { favouriteController } from './favourite.controller';

// Mounted at /patients/me/favourites. The patient is the token subject.
export const favouriteRoutes = Router();

const patientOnly = [authenticate, requireRole(USER_ROLE.PATIENT)];

favouriteRoutes
  .get('/', ...patientOnly, validateRequest(favouriteValidation.listSchema), favouriteController.list)
  .post('/:doctorId', ...patientOnly, validateRequest(favouriteValidation.doctorSchema), favouriteController.add)
  .delete('/:doctorId', ...patientOnly, validateRequest(favouriteValidation.doctorSchema), favouriteController.remove);

// ---- OpenAPI -----------------------------------------------------------------------
const bearer = [{ bearerAuth: [] }];
const common = { 401: { description: 'Not authenticated' }, 403: { description: 'Not a patient' } };

registerRoute({
  method: 'get',
  path: '/patients/me/favourites',
  tags: ['favourites'],
  summary:
    'Patient only. Favourite doctors, most recently added first, in the same card shape as GET /doctors (isFavourite true). A suspended doctor is left out while suspended and returns when unsuspended; ratingAvg / ratingCount are null unless the doctor\'s reviews are public. Paginated (meta)',
  request: { query: favouriteBodies.listQuery },
  security: bearer,
  responses: { 200: { description: 'Public doctor cards with pagination in meta' }, 400: { description: 'Invalid query' }, ...common },
});
registerRoute({
  method: 'post',
  path: '/patients/me/favourites/{doctorId}',
  tags: ['favourites'],
  summary: 'Patient only. Add a doctor to favourites. Idempotent: 201 when added, 200 when it already was',
  request: { params: favouriteBodies.doctorIdParams },
  security: bearer,
  responses: {
    200: { description: 'Already a favourite. data: { doctorId, isFavourite: true, added: false }' },
    201: { description: 'Added. data: { doctorId, isFavourite: true, added: true }' },
    400: { description: 'Invalid doctor id' },
    ...common,
    404: { description: 'No such doctor visible to patients (unapproved, suspended or deleted)' },
  },
});
registerRoute({
  method: 'delete',
  path: '/patients/me/favourites/{doctorId}',
  tags: ['favourites'],
  summary: 'Patient only. Remove a doctor from favourites. Idempotent; works for a suspended doctor too',
  request: { params: favouriteBodies.doctorIdParams },
  security: bearer,
  responses: {
    200: { description: 'data: { doctorId, isFavourite: false, removed }' },
    400: { description: 'Invalid doctor id' },
    ...common,
  },
});
