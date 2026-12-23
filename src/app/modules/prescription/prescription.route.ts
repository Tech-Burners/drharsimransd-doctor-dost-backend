import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency, STALE_IDEMPOTENCY_KEY_MS } from '../../middleware/requireIdempotency';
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
  requireIdempotency({ recover: prescriptionController.recoverByCall, staleAfterMs: STALE_IDEMPOTENCY_KEY_MS }),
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

// Mounted at /admin/prescriptions -> read only
export const adminPrescriptionRoutes = Router();
adminPrescriptionRoutes
  .get('/', authenticate, requireRole(USER_ROLE.ADMIN), validateRequest(prescriptionValidation.adminListSchema), prescriptionController.adminList)
  .get('/:callId', authenticate, requireRole(USER_ROLE.ADMIN), validateRequest(prescriptionValidation.adminGetSchema), prescriptionController.adminGetOne);

const bearer = [{ bearerAuth: [] }];

registerRoute({
  method: 'get',
  path: '/admin/prescriptions',
  tags: ['admin'],
  summary: 'Admin only, read only. Prescriptions newest first (by submittedAt), without their content. Filters: doctorId, patientId, from / to on submittedAt (ISO, inclusive); paginated',
  security: bearer,
  request: { query: prescriptionBodies.adminListQuery },
  responses: {
    200: { description: 'Rows { id, callId, submittedAt, callEndedEarly, medicineCount, doctor { id, name, registrationNumber } (snapshots at submit), patient { id, name } }, meta { page, limit, total, totalPage }' },
    400: { description: 'Invalid query' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});

registerRoute({
  method: 'get',
  path: '/admin/prescriptions/{callId}',
  tags: ['admin'],
  summary:
    'Admin only, read only. One prescription by call id: content, doctor snapshot, patient, and a short-lived signed PDF URL. A reason is required (as for call photos); the read is recorded in the append-only PrescriptionAccessLog (admin, reason, note, IP, user agent) before anything is returned. No edit or delete exists',
  security: bearer,
  request: {
    params: prescriptionBodies.prescriptionParams,
    query: z.object({
      reason: z
        .enum(['patient_complaint', 'medico_legal', 'quality_audit', 'other'])
        .openapi({ description: 'Required (audit-logged)' }),
      note: z.string().max(500).optional().openapi({ description: 'Required when reason is "other"' }),
    }),
  },
  responses: {
    200: { description: '{ id, callId, doctorId, patient { id, name }, submittedAt, callEndedEarly, doctor snapshot, chiefComplaint, comorbidities, medicines, advice, pdfUrl, pdfUrlExpiresInSeconds }' },
    400: { description: 'No reason, an unknown reason, or reason "other" without a note' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
    404: { description: 'No prescription for this call, or its document is not available' },
    503: { description: 'Document storage unavailable' },
  },
});

registerRoute({
  method: 'post',
  path: '/calls/{id}/prescription',
  tags: ['prescriptions'],
  summary:
    'Doctor only, own call only, before the deadline. Requires Idempotency-Key. The key and body hash are also stored on the prescription: a retry with the same key and body returns that prescription (201, header Idempotent-Replayed) even after the 24 h key record expired, the server crashed mid-request, or the deadline passed; a prescription from any other request is 409 already_submitted. A request still running answers 409 request_in_progress (for up to 5 min after a crash). In ONE session: the prescription is stored, the call becomes submitted and the held earning is released. The server sets callEndedEarly and the doctor snapshots; none is accepted from the body',
  security: bearer,
  request: {
    params: prescriptionBodies.callIdParams,
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    body: { required: true, content: { 'application/json': { schema: prescriptionBodies.submitBody } } },
  },
  responses: {
    201: { description: '{ prescriptionId, callId, submittedAt, callEndedEarly, earningReleased }' },
    404: { description: 'Not found, or not your call' },
    409: {
      description:
        'Cannot submit. meta.code: already_submitted (a prescription exists for this call), deadline_passed (the window closed or the call expired), or not_allowed (free call needing none, call not ended, call refunded, or the state changed: refresh); request_in_progress / idempotency_key_reused from the Idempotency-Key',
    },
    422: {
      description:
        'The doctor has no registration number on file, or (meta.code = unsupported_script) a text field holds characters the prescription PDF cannot print: English only for now. meta.errorSources[0].path names the field, e.g. "advice" or "medicines.0.name"',
    },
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
