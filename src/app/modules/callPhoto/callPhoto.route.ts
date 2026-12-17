import { RequestHandler, Router } from 'express';
import httpStatus from 'http-status';
import multer, { MulterError } from 'multer';
import { z } from 'zod';
import AppError from '../../error/AppError';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { ok, registerRoute } from '../../../shared/openapi';
import { CALL_PHOTO_HARD_MAX_BYTES } from '../platformSetting/platformSetting.constants';
import { callPhotoBodies, callPhotoValidation } from './callPhoto.validation';
import { callPhotoController } from './callPhoto.controller';

export const callPhotoRoutes = Router();

const { PATIENT, DOCTOR, ADMIN } = USER_ROLE;

// In memory: the bytes are sniffed, cleaned and re-encoded before anything is stored. Multer's
// limit is the hard ceiling; the service applies PlatformSetting.callPhotoMaxBytes below it.
const multerSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CALL_PHOTO_HARD_MAX_BYTES, files: 1, fields: 5 },
}).single('photo');

const receivePhoto: RequestHandler = (req, res, next) =>
  multerSingle(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(httpStatus.REQUEST_ENTITY_TOO_LARGE, 'The file is too large'));
    }
    if (err instanceof MulterError) return next(new AppError(httpStatus.BAD_REQUEST, 'Send one file in the "photo" form field'));
    return next(err);
  });

// authenticate -> requireRole -> (upload | validation) -> controller. Ownership is in the service.
callPhotoRoutes
  .post('/photos/uploads', authenticate, requireRole(PATIENT), receivePhoto, callPhotoController.upload)
  .post('/:id/photos', authenticate, requireRole(PATIENT), validateRequest(callPhotoValidation.addSchema), callPhotoController.add)
  .get('/:id/photos', authenticate, requireRole(PATIENT, DOCTOR, ADMIN), validateRequest(callPhotoValidation.listSchema), callPhotoController.list)
  .post('/:id/photo-request', authenticate, requireRole(DOCTOR), validateRequest(callPhotoValidation.requestSchema), callPhotoController.requestPhotos);

// ---- OpenAPI ----------------------------------------------------------------------------
const bearer = [{ bearerAuth: [] }];
const ts = z.string().datetime().nullable();

export const CallPhotoSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['image', 'pdf']),
    contentType: z.string().openapi({ description: 'image/jpeg for every image (re-encoded, EXIF/GPS removed), or application/pdf' }),
    sizeBytes: z.number().int(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    attachedAt: ts,
    attachedDuring: z.enum(['before_call', 'during_call']).nullable(),
    thumbnailUrl: z.string().nullable().openapi({ description: 'Short-lived signed URL of a JPEG thumbnail (max 320 px). null for a PDF' }),
  })
  .openapi('CallPhoto');
const CallPhotoWithUrlSchema = CallPhotoSchema.extend({
  url: z.string().openapi({ description: 'Short-lived signed URL of the full image (max 2560 px) or the PDF' }),
}).openapi('CallPhotoWithUrl');

registerRoute({
  method: 'post',
  path: '/calls/photos/uploads',
  tags: ['call photos'],
  summary:
    'Patient only. Upload one photo (multipart field "photo"): JPEG, PNG, WebP or HEIC, plus PDF when PlatformSetting.callPhotoAllowPdf. The type is read from the bytes. Images are re-encoded as JPEG with EXIF/GPS removed and get a thumbnail; stored privately. Returns photoId to pass to POST /calls (photoIds) or POST /calls/{id}/photos. An upload not attached to a call within 24 hours is deleted',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'multipart/form-data': { schema: z.object({ photo: z.string().openapi({ type: 'string', format: 'binary' }) }) } },
    },
  },
  responses: {
    201: ok(
      'Uploaded',
      CallPhotoSchema.extend({
        photoId: z.string(),
        urlExpiresInSeconds: z.number().int(),
        expiresIfUnattachedAt: z.string().datetime(),
      }),
    ),
    400: { description: 'No file in the "photo" field' },
    413: { description: 'Larger than PlatformSetting.callPhotoMaxBytes (default 10 MB)' },
    415: { description: 'Not an accepted type, or the image cannot be read' },
    429: { description: 'Too many uploads, or too many photos not yet shared with a call' },
    503: { description: 'Photo storage unavailable' },
  },
});

registerRoute({
  method: 'post',
  path: '/calls/{id}/photos',
  tags: ['call photos'],
  summary:
    'Patient only, own call, while it is ringing or active. Share uploaded photos with the doctor; repeatable, up to PlatformSetting.callPhotoMaxPerCall (default 10) per call. A retry with photos already on this call is a no-op. The doctor gets the socket event call:photo-added { callId, photoCount, photos[] with thumbnailUrl and url }',
  security: bearer,
  request: { params: callPhotoBodies.idParams, body: { required: true, content: { 'application/json': { schema: callPhotoBodies.addBody } } } },
  responses: {
    200: ok('Shared', z.object({ callId: z.string(), photoCount: z.number().int(), maxPerCall: z.number().int(), added: z.array(CallPhotoSchema) })),
    404: { description: 'Call or photo not found (or not yours, or the upload expired)' },
    409: { description: 'The call is no longer ringing or active, or a photo is already on another call' },
    422: { description: 'Over the per-call photo limit' },
  },
});

registerRoute({
  method: 'get',
  path: '/calls/{id}/photos',
  tags: ['call photos'],
  summary:
    'The photos of a call with short-lived signed URLs (thumbnail and full). The call\'s patient; the call\'s doctor while it rings or runs and afterwards per PlatformSetting.callPhotoDoctorAccess (default call_history: from the call history for as long as the photos are kept; until_prescription: only while a paid call\'s prescription is still due; during_call: only during the call); an admin with a reason, audit-logged in CallPhotoAccessLog before any URL is returned',
  security: bearer,
  request: {
    params: callPhotoBodies.idParams,
    query: z.object({
      reason: z
        .enum(['patient_complaint', 'medico_legal', 'quality_audit', 'other'])
        .optional()
        .openapi({ description: 'Required for an admin (audit-logged). Ignored for the patient and the doctor' }),
      note: z.string().max(500).optional().openapi({ description: 'Admin only. Required when reason is "other"' }),
    }),
  },
  responses: {
    200: ok(
      'Photos',
      z.object({
        callId: z.string(),
        photoCount: z.number().int(),
        urlExpiresInSeconds: z.number().int(),
        doctorAccess: z.object({ mode: z.enum(['during_call', 'until_prescription', 'call_history']), allowed: z.boolean() }).optional(),
        photos: z.array(CallPhotoWithUrlSchema),
      }),
    ),
    400: { description: 'Admin without a reason (or reason "other" without a note)' },
    403: { description: 'Doctor: the photos are no longer available after the call' },
    404: { description: 'Not found, or not your call' },
  },
});

registerRoute({
  method: 'post',
  path: '/calls/{id}/photo-request',
  tags: ['call photos'],
  summary:
    'Doctor only, own call, active only. Ask the patient for photos: the patient gets the socket event call:photo-requested { callId, note, requestedAt, photoCount, maxPerCall }. Rate-limited: once per 30 seconds and 10 times per call',
  security: bearer,
  request: { params: callPhotoBodies.idParams, body: { required: false, content: { 'application/json': { schema: callPhotoBodies.requestBody } } } },
  responses: {
    200: ok('Requested', z.object({ callId: z.string(), requested: z.literal(true), requestedAt: z.string().datetime() })),
    404: { description: 'Not found / not yours' },
    409: { description: 'The call is not active' },
    429: { description: 'Asked too recently, or too many times on this call' },
  },
});
