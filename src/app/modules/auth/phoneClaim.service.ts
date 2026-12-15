// Doctor phone claims (anti-squatting).
//
// A VERIFIED doctor phone is exclusive: the unique partial index on User enforces it.
// An UNVERIFIED phone is only a claim. It blocks other doctors for PHONE_CLAIM_TTL_HOURS
// (default 24) from User.phoneClaimedAt and is then released: another doctor may claim it,
// which clears the stale claim from the first account. Whoever verifies the number by OTP
// wins outright, and every other unverified claim on it is cleared.
//
// Patients are outside this: their phone is optional, unverified and not unique.
// No transaction: each step is one conditional write and a lost race only means a claim
// someone can make again; the verified index is what guarantees exclusivity.
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import config from '../../config';
import { User } from '../user/user.model';
import { USER_ROLE } from '../user/user.constants';

export const PHONE_IN_USE_MESSAGE = 'This phone number is already in use by another account';

/** A claim made at or before this instant is released. */
export const claimCutoff = (now: Date): Date => new Date(now.getTime() - config.phone_claim_ttl_hours * 3600 * 1000);

// Accounts from before phoneClaimedAt existed fall back to their creation time.
const liveClaim = (cutoff: Date) => ({
  $or: [{ phoneClaimedAt: { $gt: cutoff } }, { phoneClaimedAt: null, createdAt: { $gt: cutoff } }],
});
const staleClaim = (cutoff: Date) => ({
  $or: [{ phoneClaimedAt: { $lte: cutoff } }, { phoneClaimedAt: null, createdAt: { $lte: cutoff } }],
});

/** Another doctor holding the number exclusively: verified, or an unexpired claim. */
const isHeldByAnother = async (userId: string | null, phone: string, now: Date): Promise<boolean> => {
  const holder = await User.findOne({
    ...(userId && { _id: { $ne: userId } }),
    role: USER_ROLE.DOCTOR,
    phone,
    $or: [{ phoneVerified: true }, { phoneVerified: { $ne: true }, ...liveClaim(claimCutoff(now)) }],
  })
    .select('_id')
    .lean();
  return Boolean(holder);
};

/** Clear expired unverified claims on this number held by other doctors. */
const releaseStaleClaims = (userId: string | null, phone: string, now: Date) =>
  User.updateMany(
    {
      ...(userId && { _id: { $ne: userId } }),
      role: USER_ROLE.DOCTOR,
      phone,
      phoneVerified: { $ne: true },
      ...staleClaim(claimCutoff(now)),
    },
    { $set: { phone: '', phoneClaimedAt: null } },
  );

/**
 * Before a doctor's account takes `phone` as an unverified number. 409 while another doctor
 * holds it; otherwise stale claims are released. Returns the fields the caller writes.
 */
const prepareClaim = async (userId: string | null, phone: string, now: Date = new Date()) => {
  if (await isHeldByAnother(userId, phone, now)) {
    throw new AppError(httpStatus.CONFLICT, PHONE_IN_USE_MESSAGE);
  }
  await releaseStaleClaims(userId, phone, now);
  return { phone, phoneVerified: false, phoneClaimedAt: now };
};

/** For registration, which must not reveal whether a number is taken: true if claimable. */
const isClaimable = async (phone: string, now: Date = new Date()) => !(await isHeldByAnother(null, phone, now));

/** After `userId` verified `phone` by OTP: every other unverified claim on it is cleared. */
const onVerified = (userId: string, phone: string) =>
  User.updateMany(
    { _id: { $ne: userId }, role: USER_ROLE.DOCTOR, phone, phoneVerified: { $ne: true } },
    { $set: { phone: '', phoneClaimedAt: null } },
  );

export const phoneClaimService = { prepareClaim, isClaimable, releaseStaleClaims, onVerified };
