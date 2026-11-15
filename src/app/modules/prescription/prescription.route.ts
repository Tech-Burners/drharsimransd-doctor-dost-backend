import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { prescriptionBodies, prescriptionValidation } from './prescription.validation';
import { prescriptionController } from './prescription.controller';

// Mounted at /calls  -> POST /calls/:id/prescription
export const prescriptionCallRoutes = Router();
prescriptionCallRoutes.post(
  '/:id/prescription',
  authenticate,
  requireRole(USER_ROLE.DOCTOR),
  validateRequest(prescriptionValidation.submitSchema),
  requireIdempotency(),
  prescriptionController.submit,
);

// Mounted at /prescriptions  -> GET /prescriptions/:callId
export const prescriptionRoutes = Router();
prescriptionRoutes.get(
  '/:callId',
  authenticate,
  requireRole(USER_ROLE.PATIENT, USER_ROLE.DOCTOR),
  validateRequest(prescriptionValidation.getSchema),
  prescriptionController.getOne,
);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'post',
  path: '/calls/{id}/prescription',
  tags: ['prescriptions'],
  summary:
    'Doctor only, own call only, before the deadline. Requires Idempotency-Key. In ONE session: the prescription is stored, the call becomes submitted and the held earning is released. The server sets callEndedEarly and the doctor snapshots; none is accepted from the body',
  security: bearer,
  request: {
    params: prescriptionBodies.callIdParams,
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    body: { required: true, content: { 'application/json': { schema: prescriptionBodies.submitBody } } },
  },
  responses: {
    201: { description: '{ prescriptionId, callId, submittedAt, callEndedEarly, earningReleased }' },
    404: { description: 'Not found, or not your call' },
    409: { description: 'Not required (free call), already submitted, window closed, call not ended, or the call was refunded' },
    422: { description: 'The doctor has no registration number on file' },
    503: { description: 'Document storage unavailable' },
  },
});

registerRoute({
  method: 'get',
  path: '/prescriptions/{callId}',
  tags: ['prescriptions'],
  summary: 'The prescription with a short-lived signed PDF URL. Only the patient and the doctor of that call',
  security: bearer,
  request: { params: prescriptionBodies.prescriptionParams },
  responses: {
    200: { description: '{ doctor snapshot, medicines, advice, callEndedEarly, pdfUrl, pdfUrlExpiresInSeconds }' },
    404: { description: 'No such prescription, or not yours' },
  },
});
