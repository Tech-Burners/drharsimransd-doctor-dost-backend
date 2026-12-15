// Doctor phone verification. The subject is always the authenticated actor: the account,
// and therefore the phone number, come from the token and the database. The request body
// carries only the code.
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { otpService } from '../otp/otp.service';
import { User } from '../user/user.model';
import { USER_ROLE } from '../user/user.constants';
import { enforce } from '../../../shared/rateLimit';
import { logger } from '../../../shared/logger';
import { sendSms, SmsNotConfiguredError } from '../../../shared/sms';
import config from '../../config';
import { AUTH_LIMITS as L, PHONE_REGEX } from './auth.constants';
import { PHONE_IN_USE_MESSAGE, phoneClaimService } from './phoneClaim.service';

export interface Actor {
  userId: string;
  role: string;
}

const PURPOSE = 'phone-verification' as const;

const maskPhone = (phone: string) => `${'*'.repeat(Math.max(phone.length - 4, 0))}${phone.slice(-4)}`;

const loadDoctorUser = async (actor: Actor) => {
  if (actor.role !== USER_ROLE.DOCTOR) {
    throw new AppError(httpStatus.FORBIDDEN, 'Only doctors verify a phone number');
  }
  const user = await User.findById(actor.userId);
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  if (!user.phone || !PHONE_REGEX.test(user.phone)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      'No valid phone number on your account. Send one with the country code, e.g. { "phone": "+919876543210" }.',
    );
  }
  return user;
};

/**
 * A doctor with no verified phone may set the number here (registration no longer requires
 * one). It is written to the actor's own account, unverified, before the code is sent; the
 * verify step then confirms it. A verified phone is never replaced through this route.
 */
const setUnverifiedPhone = async (actor: Actor, phone: string) => {
  const current = await User.findById(actor.userId).select('role phone phoneVerified').lean();
  if (!current) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  if (current.role !== USER_ROLE.DOCTOR) {
    throw new AppError(httpStatus.FORBIDDEN, 'Only doctors verify a phone number');
  }
  if (current.phoneVerified) {
    throw new AppError(httpStatus.CONFLICT, 'Phone number is already verified');
  }
  // (Re)claim: 409 while another doctor holds it; a stale claim elsewhere is released, and
  // this account's claim window starts again.
  const fields = await phoneClaimService.prepareClaim(actor.userId, phone);
  const updated = await User.findOneAndUpdate(
    { _id: actor.userId, role: USER_ROLE.DOCTOR, phoneVerified: { $ne: true } },
    { $set: fields },
  );
  if (!updated) throw new AppError(httpStatus.CONFLICT, 'Phone number is already verified');
};

const sendOtp = async (actor: Actor, ip: string, phone?: string) => {
  await enforce(`phoneotp:send:user:${actor.userId}`, L.PHONE_SEND_USER_LIMIT, L.PHONE_SEND_WINDOW_S, 'Too many OTP requests. Try again later.');
  await enforce(`phoneotp:send:ip:${ip}`, L.PHONE_SEND_IP_LIMIT, L.PHONE_SEND_WINDOW_S, 'Too many OTP requests. Try again later.');

  if (phone) await setUnverifiedPhone(actor, phone.trim());

  const user = await loadDoctorUser(actor);
  if (user.phoneVerified) {
    throw new AppError(httpStatus.CONFLICT, 'Phone number is already verified');
  }
  // Sending to the number already on the account renews its claim (or refuses if another
  // doctor took it over after this claim expired).
  if (!phone) await setUnverifiedPhone(actor, user.phone);

  const issued = await otpService.issueOtp({ sentTo: user.phone, receiverType: 'phone', purpose: PURPOSE });
  if (!issued.ok) {
    throw new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      `Please wait ${issued.retryAfterSeconds} seconds before requesting another OTP`,
    );
  }

  try {
    await sendSms(
      user.phone,
      `Your DoctorDost verification code is ${issued.code}. It expires in ${config.otp_expire_time} minutes. Do not share it with anyone.`,
    );
  } catch (err) {
    // Not delivered: withdraw the code and the cooldown so the doctor can try again.
    await otpService.revokeOtp(user.phone, PURPOSE);
    logger.error({ err, userId: actor.userId }, 'phone OTP SMS failed');
    if (err instanceof SmsNotConfiguredError) {
      throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'SMS service is not available. Please try again later.');
    }
    throw new AppError(httpStatus.BAD_GATEWAY, 'Could not send the SMS. Please try again.');
  }

  return {
    sentTo: maskPhone(user.phone),
    expiresInSeconds: config.otp_expire_time * 60,
    resendAfterSeconds: 60,
  };
};

const FAILURE_MESSAGE = {
  not_found: 'No active OTP. Request a new one.',
  expired: 'This OTP has expired. Request a new one.',
  used: 'This OTP has already been used.',
  invalid: 'Incorrect OTP',
} as const;

const verifyOtp = async (actor: Actor, otp: string) => {
  await enforce(`phoneotp:verify:user:${actor.userId}`, L.PHONE_VERIFY_USER_LIMIT, L.PHONE_VERIFY_WINDOW_S, 'Too many attempts. Try again later.');

  const user = await loadDoctorUser(actor);
  if (user.phoneVerified) {
    throw new AppError(httpStatus.CONFLICT, 'Phone number is already verified');
  }

  const result = await otpService.consumeOtp(user.phone, PURPOSE, otp);
  if (!result.ok) {
    if (result.reason === 'locked') {
      throw new AppError(httpStatus.TOO_MANY_REQUESTS, 'Too many incorrect attempts. Request a new OTP.');
    }
    throw new AppError(httpStatus.BAD_REQUEST, FAILURE_MESSAGE[result.reason]);
  }

  // Only if the phone is still the one that was verified. The account and phone both come
  // from this actor's record, so no other user's document can be touched.
  let updated;
  try {
    updated = await User.findOneAndUpdate(
      { _id: actor.userId, phone: user.phone, role: USER_ROLE.DOCTOR },
      { $set: { phoneVerified: true, phoneClaimedAt: null } },
      { new: true },
    );
  } catch (err) {
    // Another doctor verified this number first: verified phones are unique.
    if ((err as { code?: number }).code === 11000) throw new AppError(httpStatus.CONFLICT, PHONE_IN_USE_MESSAGE);
    throw err;
  }
  if (!updated) {
    throw new AppError(httpStatus.CONFLICT, 'Your phone number changed during verification. Start again.');
  }
  // Verified by OTP: the number is this doctor's. Unverified claims elsewhere are cleared.
  await phoneClaimService.onVerified(actor.userId, user.phone);

  return { phoneVerified: true };
};

export const phoneVerificationService = { sendOtp, verifyOtp };
