import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { ok, registerRoute } from '../../../shared/openapi';
import { consentBodies, consentValidation } from './consent.validation';
import { consentController } from './consent.controller';

// Mounted at /users/me/consents.
export const consentRoutes = Router();

const { PATIENT, DOCTOR } = USER_ROLE;

consentRoutes
  .post('/', authenticate, requireRole(PATIENT, DOCTOR), validateRequest(consentValidation.giveSchema), consentController.give)
  .get('/', authenticate, requireRole(PATIENT, DOCTOR), consentController.list);

// ---- OpenAPI -----------------------------------------------------------------------
const bearer = [{ bearerAuth: [] }];
const status = z.object({
  currentVersion: z.string().openapi({ description: 'The version a user must have accepted (PlatformSetting.recordingConsentVersion, also in GET /config/public)' }),
  acceptedVersion: z.string().nullable(),
  acceptedAt: z.string().datetime().nullable(),
  isCurrent: z.boolean().openapi({ description: 'false: POST /calls (patient) and going online (doctor) answer 403 with meta.errorSources[0].path = "recordingConsent"' }),
});
const consentRow = z.object({
  id: z.string(),
  type: z.literal('recording'),
  version: z.string(),
  acceptedAt: z.string().datetime(),
  recordedAt: z.string().datetime(),
});

registerRoute({
  method: 'post',
  path: '/users/me/consents',
  tags: ['consents'],
  summary: 'Patient or doctor. Record that the user accepted the call recording consent. version must be the current one; every acceptance is kept as history. Required before POST /calls (patient) and before going online (doctor)',
  request: { body: { required: true, content: { 'application/json': { schema: consentBodies.giveBody } } } },
  security: bearer,
  responses: {
    201: ok('Recorded', z.object({ consent: consentRow, recording: status })),
    400: { description: 'Validation error, or acceptedAt in the future' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not a patient or doctor' },
    422: { description: 'version is not the current one (meta.errorSources[0].path = "version")' },
  },
});
registerRoute({
  method: 'get',
  path: '/users/me/consents',
  tags: ['consents'],
  summary: 'Patient or doctor. Current recording consent status and the history, newest first (up to 200)',
  security: bearer,
  responses: {
    200: ok('Consents', z.object({ recording: status, history: z.array(consentRow) })),
    401: { description: 'Not authenticated' },
    403: { description: 'Not a patient or doctor' },
  },
});
