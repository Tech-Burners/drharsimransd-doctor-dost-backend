import { Router } from 'express';
import auth from '../../middleware/auth';
import fileUpload from '../../middleware/fileUpload';
import parseData from '../../middleware/parseData';
import validateRequest from '../../middleware/validateRequest';
import { otpValidation } from '../otp/otp.validation';
import { userController } from './user.controller';
import { keepStoredName } from './keepStoredName';
import { userBodies, userValidation } from './user.validation';
import { z } from 'zod';
import { ok, registerRoute } from '../../../shared/openapi';
import { USER_ROLE } from './user.constants';
import { limiter } from '../../utils/limiter';
import { legacySignup } from '../../middleware/legacySignup';
import multer from 'multer';
import { DOCTOR_PROFILE_UPLOAD_MAX_BYTES } from '../../utils/fileHelper';
const upload = fileUpload('./public/uploads/profile');
// Doctor profile: every file stays in memory. The certificate and signature go to private storage
// and must never touch public/ (served to anyone); the profile image is written there afterwards.
const doctorProfileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DOCTOR_PROFILE_UPLOAD_MAX_BYTES, files: 3 },
});

export const userRoutes = Router();

userRoutes
  .post(
    '/create',
    legacySignup, // retired flow: see middleware/legacySignup.ts
    limiter.createUserLimiter,
    validateRequest(userValidation?.userValidationSchema),
    userController.createUser,
  )


  .post(
    '/create-user-verify-otp',
    legacySignup,
    validateRequest(otpValidation.verifyOtpZodSchema),
    userController.userCreateVarification,
  )

  .patch(
    "/update-my-profile",
    auth(USER_ROLE.PATIENT,USER_ROLE.DOCTOR, USER_ROLE.ADMIN),
    upload.single('image'),
    parseData(),
    keepStoredName(),
    validateRequest(userValidation.updateMyProfileSchema),
    userController.updateMyProfile
  )


  .patch(
    '/complete-patient-profile',
    auth(USER_ROLE.PATIENT),
    upload.fields([{ name: 'image', maxCount: 1 }]),
    parseData(),
    keepStoredName({ required: true }),
    validateRequest(userValidation.completePatientProfileSchema),
    userController.completePatientProfile,
  )

  .patch(
    '/complete-doctor-profile',
    auth(USER_ROLE.DOCTOR),
    doctorProfileUpload.fields([
      { name: 'image', maxCount: 1 },
      { name: 'signature', maxCount: 1 },
      { name: 'certificate', maxCount: 1 },
    ]),
    parseData(),
    keepStoredName({ required: true }),
    validateRequest(userValidation.completeDoctorProfileSchema),
    userController.completeDoctorProfile,
  )

  .post(
    "/testing-email",
    auth(USER_ROLE.ADMIN), // was public: an open mail relay with caller-chosen recipient and content
    userController.sendEmailTesting,
  )

  .patch(
    "/update-status/:userId",
    auth(USER_ROLE.ADMIN),
    userController.updateUserStatus
  )

  .get(
    '/my-profile',
    auth(USER_ROLE.PATIENT,USER_ROLE.DOCTOR, USER_ROLE.ADMIN),
    userController.getMyProfile,
  )




// ---- OpenAPI -----------------------------------------------------------------------
// The two legacy signup routes (/create, /create-user-verify-otp) are retired (decision 28)
// and deliberately not documented; /auth/register is the only signup.
const bearer = [{ bearerAuth: [] }];

const UserProfileSchema = z
  .object({
    _id: z.string(),
    name: z.string(),
    email: z.string(),
    role: z.enum(['patient', 'doctor', 'admin']),
    phone: z.string().openapi({ description: "'' when not set" }),
    phoneVerified: z.boolean(),
    emailVerified: z.boolean(),
    profileImage: z.string(),
    gender: z.enum(['male', 'female', 'other']).optional(),
    dateOfBirth: z.string().datetime().optional(),
    status: z.enum(['active', 'blocked']),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .passthrough()
  .openapi('UserProfile', { description: 'The account. Never carries the password' });

/** JSON, or multipart/form-data with the same fields as a JSON string in `data` plus files. */
const jsonOrMultipart = (schema: z.ZodTypeAny, files: Record<string, string>) => ({
  body: {
    required: true,
    content: {
      'application/json': { schema },
      'multipart/form-data': {
        schema: z.object({
          data: z.string().openapi({ description: 'The JSON body as a string' }),
          ...Object.fromEntries(
            Object.entries(files).map(([k, d]) => [k, z.any().openapi({ type: 'string', format: 'binary', description: d })]),
          ),
        }),
      },
    },
  },
});

const authErrors = {
  401: { description: 'Not authenticated' },
  403: { description: 'Wrong role, or account blocked' },
};

registerRoute({
  method: 'get',
  path: '/users/my-profile',
  tags: ['users'],
  summary: 'Any signed-in role. The authenticated account',
  security: bearer,
  responses: { 200: ok('The account', UserProfileSchema.nullable()), ...authErrors },
});

registerRoute({
  method: 'patch',
  path: '/users/update-my-profile',
  tags: ['users'],
  summary:
    'Any signed-in role. Update name, phone, gender, dateOfBirth and the profile image. role, email, status, password and the verification flags are ignored. A changed phone is stored unverified',
  security: bearer,
  request: jsonOrMultipart(userBodies.updateMyProfileBody, { image: 'Profile image' }),
  responses: {
    200: ok('The updated account', UserProfileSchema),
    400: { description: 'Validation error' },
    409: { description: 'The phone number is in use by another doctor; or (doctor) meta.code = verified_field_locked: a doctor tried to change a verified field (name, registrationNumber, medicalCouncil, specialty, qualification, certificates, signature) while verification is pending or approved, or while suspended. One errorSources entry per field (path = field name). Nothing is saved. The same value sent again is not a change. The uploaded image is not kept' },
    422: { description: 'meta.code = unsupported_script: a new name holds characters the prescription PDF cannot print (English / Latin only). errorSources[0].path = "name". An unchanged name already on the account is accepted' },
    ...authErrors,
  },
});

registerRoute({
  method: 'patch',
  path: '/users/complete-patient-profile',
  tags: ['users'],
  summary: 'Patient only. Name, gender and date of birth (the doctor sees the age and gender on calls), optional image',
  security: bearer,
  request: jsonOrMultipart(userBodies.completePatientProfileBody, { image: 'Profile image' }),
  responses: {
    200: ok('The updated account', UserProfileSchema),
    400: { description: 'Validation error, or no name in the body and none on the account (path name)' },
    404: { description: 'User not found' },
    422: { description: 'meta.code = unsupported_script: a new name holds characters the prescription PDF cannot print (English / Latin only). errorSources[0].path = "name". An unchanged name already on the account is accepted' },
    ...authErrors,
  },
});

registerRoute({
  method: 'patch',
  path: '/users/complete-doctor-profile',
  tags: ['users'],
  summary:
    'Doctor only. Professional profile, optional phone (stored unverified when changed, as a claim other doctors cannot take for PHONE_CLAIM_TTL_HOURS; verify it through /auth/phone/*), optional image, signature and certificate. The certificate (JPEG / PNG / WebP / PDF, max 10 MB) and the signature (PNG / JPEG, max 2 MB, drawn on prescriptions) are PRIVATE: kept in private storage, type read from the bytes, never given a public link; the doctor reads them back as short-lived signed URLs (GET /doctor/me profile.certificateUrl / signatureUrl), admins in the verification queue. The response doctor.certificatePath / signaturePath are storage keys, not URLs. No rates: propose them with POST /doctor/rate-requests, approved by the admin (a body with dayRate / nightRate is a 400)',
  security: bearer,
  request: jsonOrMultipart(userBodies.completeDoctorProfileBody, {
    image: 'Profile image',
    signature: 'Signature image (PNG or JPEG, max 2 MB). Private',
    certificate: 'Registration certificate (JPEG, PNG, WebP or PDF, max 10 MB). Private',
  }),
  responses: {
    200: ok('The account and the doctor profile', z.object({ user: UserProfileSchema, doctor: z.record(z.unknown()) })),
    400: { description: 'Validation error, dayRate / nightRate sent (use POST /doctor/rate-requests), or no name in the body and none on the account (path name)' },
    422: { description: 'meta.code = unsupported_script: a new name holds characters the prescription PDF cannot print (English / Latin only). errorSources[0].path = "name". An unchanged name already on the account is accepted' },
    403: { description: 'Not a doctor' },
    404: { description: 'User not found' },
    409: { description: 'The phone number is verified or claimed by another doctor; or meta.code = verified_field_locked: a doctor tried to change a verified field (name, registrationNumber, medicalCouncil, specialty, qualification, certificates, signature) while verification is pending or approved, or while suspended. One errorSources entry per field (path = field name). Nothing is saved. The same value sent again is not a change. Any new certificate or signature upload counts as a change (field certificates / signature; speciality is reported as specialty). No file is kept' },
    401: { description: 'Not authenticated' },
    413: { description: 'A file is too large' },
    415: { description: 'The certificate or signature is not an accepted type (read from the file bytes)' },
    503: { description: 'Document storage is not configured or unavailable' },
  },
});

registerRoute({
  method: 'patch',
  path: '/users/update-status/{userId}',
  tags: ['users'],
  summary: 'Admin only. Block or activate a user',
  security: bearer,
  request: {
    params: z.object({ userId: z.string() }),
    body: { required: true, content: { 'application/json': { schema: z.object({ status: z.enum(['active', 'blocked']) }) } } },
  },
  responses: { 200: ok('The updated account', UserProfileSchema.nullable()), 400: { description: 'Unknown status' }, ...authErrors },
});

registerRoute({
  method: 'post',
  path: '/users/testing-email',
  tags: ['users'],
  summary: 'Admin only. Diagnostic: send a sample OTP email to check mail delivery',
  security: bearer,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: z.object({ email: z.string().email(), otp: z.string(), expiredAt: z.string() }) } },
    },
  },
  responses: { 200: { description: 'Sent' }, ...authErrors },
});
