import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { ok, PageMetaSchema, registerRoute } from '../../../shared/openapi';
import { callBodies, callValidation } from './call.validation';
import { callController } from './call.controller';

export const callRoutes = Router();

const { PATIENT, DOCTOR, ADMIN } = USER_ROLE;

// authenticate -> requireRole -> validation -> idempotency -> controller. Ownership is inside
// the service, which takes an actor and a target.
callRoutes
  .post('/', authenticate, requireRole(PATIENT), validateRequest(callValidation.startSchema), requireIdempotency(), callController.start)
  .get('/', authenticate, requireRole(PATIENT, DOCTOR, ADMIN), validateRequest(callValidation.listSchema), callController.list)
  .get('/:id', authenticate, requireRole(PATIENT, DOCTOR, ADMIN), validateRequest(callValidation.idSchema), callController.getOne)
  .post('/:id/accept', authenticate, requireRole(DOCTOR), validateRequest(callValidation.idSchema), callController.accept)
  .post('/:id/reject', authenticate, requireRole(DOCTOR), validateRequest(callValidation.idSchema), callController.reject)
  .post('/:id/cancel', authenticate, requireRole(PATIENT), validateRequest(callValidation.idSchema), callController.cancel)
  .post('/:id/end', authenticate, requireRole(PATIENT, DOCTOR), validateRequest(callValidation.idSchema), callController.end);

const bearer = [{ bearerAuth: [] }];
const idempotency = z.object({ 'Idempotency-Key': z.string().min(1).max(255) });

registerRoute({
  method: 'post',
  path: '/calls',
  tags: ['calls'],
  summary:
    'Patient only. Start a call to a doctor. Requires Idempotency-Key. The patient is the token subject; the rate (fixed once, here), the balance and the affordable duration are computed on the server. Urgent calls are priced from PlatformSetting only. Optional photoIds (from POST /calls/photos/uploads) are shared with the doctor, whose socket event call:incoming then carries photoCount and photos[] (id, kind, thumbnailUrl)',
  security: bearer,
  request: { headers: idempotency, body: { required: true, content: { 'application/json': { schema: callBodies.startBody } } } },
  responses: {
    201: { description: '{ callId, channelName, agoraAppId, agoraUid, agoraToken, ratePaisePerMin, maxAffordableSeconds, photoCount, ... }' },
    402: { description: 'Wallet balance too low (no call is created)' },
    403: { description: 'Recording consent not accepted or stale (meta.code = consent_required, meta.errorSources[0].path = "recordingConsent")' },
    404: { description: 'Doctor not found or not approved, or a photo not found (expired, or not yours)' },
    409: { description: 'Doctor offline or busy, you already have a call in progress, or a photo is already on another call' },
    422: { description: 'Doctor has no rate, urgent calls are not available (rate missing / zero / invalid), or too many photos' },
    429: { description: 'Call cooldown: wait before placing another call' },
  },
});
// ---- Call views (call.view.ts), one shape per role ------------------------------------
const paise = z.number().int().openapi({ description: 'Integer paise' });
const ts = z.string().datetime().nullable();
const callBase = {
  id: z.string(),
  status: z.enum(['ringing', 'rejected', 'missed', 'cancelled', 'active', 'completed', 'ended_low_balance', 'failed']),
  endReason: z.string().nullable(),
  timeSlot: z.enum(['day', 'night']),
  isUrgent: z.boolean(),
  ratePaisePerMin: paise,
  startedAt: ts,
  answeredAt: ts,
  endedAt: ts,
  durationSeconds: z.number().int(),
  billedMinutes: z.number().int(),
  isFreeShortCall: z.boolean(),
  prescriptionStatus: z.string(),
  photoCount: z.number().int().openapi({ description: 'Patient photos shared with this call (GET /calls/{id}/photos)' }),
  createdAt: z.string().datetime(),
};
const refund = z.object({ refundedPaise: paise, refundedAt: ts }).nullable().openapi({ description: 'Full refund from the ledger, if any (decision 23)' });
const doctorParty = z.object({ id: z.string(), name: z.string(), profileImage: z.string().nullable(), specialty: z.string().nullable() });
const patientParty = z.object({
  id: z.string(),
  name: z.string(),
  profileImage: z.string().nullable(),
  age: z.number().int().nullable(),
  gender: z.enum(['male', 'female', 'other']).nullable(),
});
export const CallPatientViewSchema = z
  .object({
    ...callBase,
    chargedPaise: paise.openapi({ description: 'What the patient was charged for this call. 0 for a free or unbilled call' }),
    refund,
    doctor: doctorParty,
    myRating: z
      .object({ id: z.string(), stars: z.number().int(), comment: z.string(), isAnonymous: z.boolean(), createdAt: ts })
      .nullable(),
  })
  .openapi('CallPatientView', { description: 'Patient view. Never carries commissionPaise or netPaise' });
export const CallDoctorViewSchema = z
  .object({
    ...callBase,
    payoutMode: z.enum(['commission', 'retainer']).openapi({
      description: "The doctor's payout mode snapshotted at call start (decision 52). A call from before the snapshot existed reads as commission",
    }),
    grossPaise: paise.openapi({ description: 'What the patient was charged, in either mode' }),
    commissionPaise: paise.nullable().openapi({ description: 'null for a retainer-mode call (no doctor share; the platform keeps 100%)' }),
    netPaise: paise.nullable().openapi({ description: "The doctor's net for this call. null for a retainer-mode call" }),
    prescriptionDeadlineAt: ts,
    photosAccessible: z.boolean().openapi({ description: 'Whether GET /calls/{id}/photos is open to the doctor now (PlatformSetting.callPhotoDoctorAccess)' }),
    patient: patientParty,
    rating: z
      .object({
        id: z.string(),
        stars: z.number().int(),
        comment: z.string(),
        isAnonymous: z.boolean(),
        reviewerName: z.string().openapi({ description: 'First name, or "Patient"' }),
        createdAt: ts,
      })
      .nullable()
      .openapi({ description: 'The rating left on this call, unless an admin hid it' }),
  })
  .openapi('CallDoctorView');
export const CallAdminViewSchema = z
  .object({
    ...callBase,
    maxAffordableSeconds: z.number().int(),
    grossPaise: paise,
    commissionPaise: paise,
    netPaise: paise,
    prescriptionDeadlineAt: ts,
    refund,
    patient: patientParty,
    doctor: doctorParty,
    rating: z
      .object({
        id: z.string(),
        stars: z.number().int(),
        comment: z.string(),
        patientDisplay: z.string(),
        isPublic: z.boolean(),
        hiddenAt: ts,
        createdAt: ts,
      })
      .nullable(),
  })
  .openapi('CallAdminView');
const CallViewSchema = z.union([CallPatientViewSchema, CallDoctorViewSchema, CallAdminViewSchema]).openapi({
  description: 'CallPatientView for a patient, CallDoctorView for a doctor, CallAdminView for an admin',
});

registerRoute({ method: 'get', path: '/calls', tags: ['calls'], summary: 'Own call history (patient or doctor; admin sees all), newest first. Shaped per role: the counterpart\'s name and avatar (a doctor also sees the patient\'s age and gender), the viewer\'s own rating, and for a patient only the charged amount', security: bearer, request: { query: callBodies.listQuery }, responses: { 200: ok('Calls, with pagination in meta', z.array(CallViewSchema), PageMetaSchema) } });
registerRoute({ method: 'get', path: '/calls/{id}', tags: ['calls'], summary: 'One call, in the same per-role shape as the history. Only a party to the call (or an admin) can read it', security: bearer, request: { params: callBodies.idParams }, responses: { 200: ok('The call', CallViewSchema), 404: { description: 'Not found, or not yours' } } });
registerRoute({ method: 'post', path: '/calls/{id}/accept', tags: ['calls'], summary: 'Doctor only, own call only. ringing -> active; returns the doctor\'s Agora token', security: bearer, request: { params: callBodies.idParams }, responses: { 200: { description: '{ channelName, agoraUid, agoraToken, ... }' }, 404: { description: 'Not found / not yours' }, 409: { description: 'No longer ringing' } } });
registerRoute({ method: 'post', path: '/calls/{id}/reject', tags: ['calls'], summary: 'Doctor only, own call only. ringing -> rejected', security: bearer, request: { params: callBodies.idParams }, responses: { 200: { description: 'Rejected' }, 409: { description: 'No longer ringing' } } });
registerRoute({
  method: 'post',
  path: '/calls/{id}/cancel',
  tags: ['calls'],
  summary:
    'Patient only, own call only. Hang up before the doctor answers: ringing -> cancelled (endReason patient_cancelled). No charge, no prescription (prescriptionStatus not_required). The doctor gets call:cancelled { callId } so the incoming screen closes; a later accept answers 409. Idempotent: an already cancelled call answers 200 the same',
  security: bearer,
  request: { params: callBodies.idParams },
  responses: {
    200: ok('Cancelled (or already cancelled)', z.object({ callId: z.string(), status: z.literal('cancelled') })),
    404: { description: 'Not found, or not your call' },
    409: { description: 'No longer ringing (answered, rejected, missed or ended)' },
  },
});
registerRoute({ method: 'post', path: '/calls/{id}/end', tags: ['calls'], summary: 'A hint that this party ended the call. Changes no state and carries no duration: the call is closed and billed from the Agora events', security: bearer, request: { params: callBodies.idParams }, responses: { 202: { description: 'Noted' }, 404: { description: 'Not found / not yours' } } });
