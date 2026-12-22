import { z } from 'zod';
import { USER_ROLE } from '../user/user.constants';
import { PASSWORD_MAX, PASSWORD_MIN, PHONE_REGEX } from './auth.constants';
import { personName } from '../../../shared/personName';

const email = z
  .string({ required_error: 'Email is required!' })
  .trim()
  .email({ message: 'Invalid email format' });

const newPassword = z
  .string({ required_error: 'Password is required!' })
  .min(PASSWORD_MIN, { message: `Password must be at least ${PASSWORD_MIN} characters long` })
  .max(PASSWORD_MAX, { message: `Password must be at most ${PASSWORD_MAX} characters long` });

const otp = z
  .string({ required_error: 'Otp is required!' })
  .regex(/^\d{6}$/, { message: 'otp must be exactly 6 digits' });

const phone = z.string().trim().regex(PHONE_REGEX, {
  message: 'Phone must include the country code, e.g. +919876543210',
});

const refreshToken = z.string({ required_error: 'Refresh token is required!' }).min(10);

// Admins are never self-registered. The phone is optional for every role: a doctor adds
// and verifies it later through /auth/phone/send-otp + /auth/phone/verify, and a verified
// phone is required before the doctor can submit verification, be approved or go online.
const registerBody = z.object({
  name: personName.optional(),
  email,
  password: newPassword,
  role: z.enum([USER_ROLE.PATIENT, USER_ROLE.DOCTOR]).optional(),
  phone: phone.optional(),
});

const loginBody = z.object({
  email: z.string({ required_error: 'Email is required!' }).trim().min(1),
  password: z.string({ required_error: 'Password is required!' }).min(1),
});

const refreshBody = z.object({ refreshToken });
const forgotBody = z.object({ email });
const resetBody = z.object({ email, otp, newPassword });
const verifyEmailBody = z.object({ email, otp });
const phoneVerifyBody = z.object({ otp });
const changePasswordBody = z.object({
  oldPassword: z.string({ required_error: 'Old password is required!' }).min(1),
  newPassword,
});
// Optional: the number to verify. Omitted, the code goes to the phone already on the account.
const phoneSendBody = z.object({ phone: phone.optional() });

// Social sign-in. role is needed only when the call creates the account (first sign-in);
// it is ignored for an account that exists. Never admin.
const socialRole = z.enum([USER_ROLE.PATIENT, USER_ROLE.DOCTOR]).optional();
const providerToken = (label: string) =>
  z.string({ required_error: `${label} is required!` }).trim().min(20).max(8192);
const googleBody = z.object({
  idToken: providerToken('idToken'),
  role: socialRole,
});
const appleBody = z.object({
  identityToken: providerToken('identityToken'),
  authorizationCode: z.string({ required_error: 'authorizationCode is required!' }).trim().min(1).max(2048),
  // Apple gives the name to the app on the first sign-in only, and never in the token.
  fullName: z
    .object({
      givenName: z.string().trim().max(50).nullish(),
      familyName: z.string().trim().max(50).nullish(),
    })
    .nullish(),
  role: socialRole,
});

export const authBodies = {
  registerBody,
  googleBody,
  appleBody,
  loginBody,
  refreshBody,
  forgotBody,
  resetBody,
  verifyEmailBody,
  phoneVerifyBody,
  phoneSendBody,
  changePasswordBody,
};

export const authValidation = {
  registerSchema: z.object({ body: registerBody }),
  loginSchema: z.object({ body: loginBody }),
  googleSchema: z.object({ body: googleBody }),
  appleSchema: z.object({ body: appleBody }),
  refreshTokenSchema: z.object({ body: refreshBody }),
  logoutSchema: z.object({ body: refreshBody }),
  forgotPasswordSchema: z.object({ body: forgotBody }),
  resetPasswordSchema: z.object({ body: resetBody }),
  verifyEmailSchema: z.object({ body: verifyEmailBody }),
  phoneVerifySchema: z.object({ body: phoneVerifyBody }),
  phoneSendSchema: z.object({ body: phoneSendBody.optional() }),
  changePasswordSchema: z.object({ body: changePasswordBody }),
};
