import { Router } from 'express';
import { z } from 'zod';
import { authController } from './auth.controller';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { authBodies, authValidation } from './auth.validation';
import { USER_ROLE } from '../user/user.constants';
import { ok, registerRoute } from '../../../shared/openapi';

export const authRoutes = Router();

// Layers: authenticate -> requireRole -> ownership inside the service.
authRoutes
  .post('/register', validateRequest(authValidation.registerSchema), authController.register)
  .post('/login', validateRequest(authValidation.loginSchema), authController.login)
  .post('/google', validateRequest(authValidation.googleSchema), authController.google)
  .post('/apple', validateRequest(authValidation.appleSchema), authController.apple)
  .post('/refresh', validateRequest(authValidation.refreshTokenSchema), authController.refresh)
  .post('/logout', validateRequest(authValidation.logoutSchema), authController.logout)
  .post('/logout-all', authenticate, requireRole(USER_ROLE.PATIENT, USER_ROLE.DOCTOR, USER_ROLE.ADMIN), authController.logoutAll)
  .post('/forgot-password', validateRequest(authValidation.forgotPasswordSchema), authController.forgotPassword)
  .post('/reset-password', validateRequest(authValidation.resetPasswordSchema), authController.resetPassword)
  .post('/verify-email', validateRequest(authValidation.verifyEmailSchema), authController.verifyEmail)
  .post(
    '/phone/send-otp',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(authValidation.phoneSendSchema),
    authController.sendPhoneOtp,
  )
  .post(
    '/phone/verify',
    authenticate,
    requireRole(USER_ROLE.DOCTOR),
    validateRequest(authValidation.phoneVerifySchema),
    authController.verifyPhoneOtp,
  )
  // Existing route, kept as it was apart from the new authentication layers.
  .patch(
    '/change-password',
    authenticate,
    requireRole(USER_ROLE.PATIENT, USER_ROLE.DOCTOR, USER_ROLE.ADMIN),
    validateRequest(authValidation.changePasswordSchema),
    authController.changePassword,
  );

// ---- OpenAPI -----------------------------------------------------------------------
const json = (schema: z.ZodTypeAny) => ({ content: { 'application/json': { schema } } });
const body = (schema: z.ZodTypeAny) => ({ body: { required: true, ...json(schema) } });
const bearer = [{ bearerAuth: [] }];

const common = {
  400: { description: 'Validation error or invalid / expired code' },
  429: { description: 'Rate limited or locked out' },
  503: { description: 'Rate limiter (Redis) unavailable' },
};

registerRoute({ method: 'post', path: '/auth/register', tags: ['auth'], summary: 'Register a patient (default) or doctor. Identical response whether or not the email exists. phone is optional for every role: a doctor adds and verifies it later (POST /auth/phone/send-otp, then /auth/phone/verify) and needs it verified before POST /doctor/verification', request: body(authBodies.registerBody), responses: { 201: { description: 'Verification code sent if registrable' }, 422: { description: 'meta.code = unsupported_script: the name holds characters the prescription PDF cannot print (English / Latin only), errorSources[0].path = "name"' }, ...common } });
registerRoute({ method: 'post', path: '/auth/login', tags: ['auth'], summary: 'Email + password, all roles', request: body(authBodies.loginBody), responses: { 200: { description: '{ user, accessToken, refreshToken }' }, 401: { description: 'Invalid email or password' }, 403: { description: 'Account blocked' }, ...common } });
const socialResponses = {
  200: { description: 'Signed in to an existing account (linked now if it matched by verified email). data: { user, accessToken, refreshToken, isNewUser: false }' },
  201: { description: 'First sign-in: account created with emailVerified true (no email OTP). data: { user, accessToken, refreshToken, isNewUser: true }. A new doctor still verifies a phone (POST /auth/phone/send-otp) and submits verification before going online' },
  400: { description: 'Validation error' },
  401: { description: 'Invalid or expired provider token (signature, issuer, audience or expiry)' },
  403: { description: 'Admin account (email + password only), or account blocked' },
  409: { description: 'The account with this email is already linked to a different identity of this provider' },
  422: { description: 'No account yet and role missing (meta.errorSources[0].path = "role": ask patient or doctor and retry with the same token if still valid), or the provider gave no verified email' },
  429: { description: 'Rate limited' },
  503: { description: 'Provider not configured (client IDs missing in env), its keys unreachable, or the rate limiter unavailable' },
};
registerRoute({ method: 'post', path: '/auth/google', tags: ['auth'], summary: 'Sign in with Google. idToken is the Google ID token from the app; verified on the server against Google\'s keys and our client IDs (GOOGLE_CLIENT_IDS). Signs in a linked account, links an account with the same verified email, or creates one (role required, patient or doctor). Same tokens as /auth/login', request: body(authBodies.googleBody), responses: socialResponses });
registerRoute({ method: 'post', path: '/auth/apple', tags: ['auth'], summary: 'Sign in with Apple. identityToken is verified on the server against Apple\'s keys and our client IDs (APPLE_CLIENT_IDS). Send fullName on the first sign-in: Apple gives it to the app only then. A private relay email (privaterelay.appleid.com) is accepted as the account email. authorizationCode is required but not exchanged with Apple in this release. Same tokens as /auth/login', request: body(authBodies.appleBody), responses: socialResponses });
registerRoute({ method: 'post', path: '/auth/refresh', tags: ['auth'], summary: 'Rotate the refresh token. Reusing a spent token revokes every session', request: body(authBodies.refreshBody), responses: { 200: { description: '{ accessToken, refreshToken }' }, 401: { description: 'Invalid, expired or reused refresh token' } } });
registerRoute({ method: 'post', path: '/auth/logout', tags: ['auth'], summary: 'Revoke one refresh token', request: body(authBodies.refreshBody), responses: { 200: { description: 'Logged out (idempotent)' } } });
registerRoute({ method: 'post', path: '/auth/logout-all', tags: ['auth'], summary: 'Bump tokenVersion and revoke every refresh token', security: bearer, responses: { 200: { description: 'Logged out everywhere' }, 401: { description: 'Not authenticated' } } });
registerRoute({ method: 'post', path: '/auth/forgot-password', tags: ['auth'], summary: 'Email a reset code. Same response whether or not the account exists', request: body(authBodies.forgotBody), responses: { 200: { description: 'Code sent if registered' }, ...common } });
registerRoute({ method: 'post', path: '/auth/reset-password', tags: ['auth'], summary: 'Verify the code, set a new password, revoke all sessions', request: body(authBodies.resetBody), responses: { 200: { description: 'Password reset' }, ...common } });
registerRoute({ method: 'post', path: '/auth/verify-email', tags: ['auth'], summary: 'Verify the emailed code', request: body(authBodies.verifyEmailBody), responses: { 200: { description: '{ emailVerified: true }' }, ...common } });
registerRoute({ method: 'post', path: '/auth/phone/send-otp', tags: ['auth'], summary: 'Doctor only. SMS a code to the phone to verify. Optional body { phone } (with country code) sets that number on the account, unverified, first; omitted, the code goes to the phone already on the account. A verified phone is never replaced here', request: { body: { required: false, ...json(authBodies.phoneSendBody) } }, security: bearer, responses: { 200: ok('Code sent', z.object({ sentTo: z.string().openapi({ description: 'Masked, last 4 digits' }), expiresInSeconds: z.number().int(), resendAfterSeconds: z.number().int() })), 400: { description: 'Invalid phone format, or no phone on the account and none sent' }, 401: { description: 'Not authenticated' }, 403: { description: 'Not a doctor' }, 409: { description: 'Already verified, or the number is in use by another account' }, 429: { description: 'Resend cooldown or rate limit' }, 502: { description: 'SMS delivery failed' }, 503: { description: 'SMS provider not configured' } } });
registerRoute({ method: 'patch', path: '/auth/change-password', tags: ['auth'], summary: 'Any signed-in role (patient, doctor, admin). Check the old password and set a new one. Every session is revoked (all access and refresh tokens, this one included) and a NEW token pair is returned for this device: the client must replace its stored tokens, every other device is signed out', request: body(authBodies.changePasswordBody), security: bearer, responses: { 200: { description: 'Password changed. data = { user (no password), accessToken, refreshToken }, the login shape. The previous access and refresh tokens no longer work' }, 400: { description: 'Validation error (new password length)' }, 401: { description: 'Not authenticated' }, 403: { description: 'Old password does not match' }, 404: { description: 'User not found' }, 409: { description: 'The password was changed concurrently by another request' } } });
registerRoute({ method: 'post', path: '/auth/phone/verify', tags: ['auth'], summary: 'Doctor only. Verify the code and set User.phoneVerified', request: body(authBodies.phoneVerifyBody), security: bearer, responses: { 200: { description: '{ phoneVerified: true }' }, 400: { description: 'Incorrect, expired or already used code' }, 401: { description: 'Not authenticated' }, 403: { description: 'Not a doctor' }, 429: { description: 'Attempt ceiling reached or rate limited' } } });
