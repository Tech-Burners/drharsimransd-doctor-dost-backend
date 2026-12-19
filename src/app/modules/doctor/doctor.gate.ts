// Doctor gates enforced in the service layer, not the UI.
//
// Phase 8 builds the availability endpoint and the verification decision endpoint; both
// MUST call these before changing state. They are here so the rule exists once and Phase 4
// can test it.
import httpStatus from 'http-status';
import AppError from '../../error/AppError';
import { User } from '../user/user.model';
import { Doctor } from './doctor.model';
import { consentService } from '../consent/consent.service';
import { RECORDING_CONSENT_REQUIRED_PATH } from '../consent/consent.constants';
import { ERROR_CODE, TErrorCode } from '../../error/errorCodes';

const PHONE_MESSAGE = 'Phone number must be verified first';

export const RATES_NOT_APPROVED_MESSAGE =
  'Your consultation rates must be approved by the admin before you go online. Propose them with POST /doctor/rate-requests.';
export const SUSPENDED_MESSAGE =
  'Your account is suspended. You cannot go online or receive calls until an admin lifts the suspension.';
export const NOT_APPROVED_MESSAGE = 'Your account must be approved by the admin before you go online.';

/** The reason a doctor cannot be online: also the HTTP error's meta.code. */
export type OnlineBlockCode = Extract<
  TErrorCode,
  'account_inactive' | 'suspended' | 'phone_not_verified' | 'not_approved' | 'consent_required' | 'rates_not_approved'
>;
export type OnlineEligibility =
  | { ok: true; doctorId: string }
  | { ok: false; doctorId: string | null; code: OnlineBlockCode; status: number; message: string; path?: string };

/**
 * THE rule for a doctor being online, used by every way in: PUT /doctor/availability, the socket
 * connect and the heartbeat that revives an expired presence key. In order: an active doctor
 * account, not suspended, phone verified, approved, the current recording consent (decision 47),
 * and approved day + night rates (decision 3). A payout destination is not needed (decision 53).
 */
export const checkOnlineEligibility = async (userId: string): Promise<OnlineEligibility> => {
  const [user, doctor] = await Promise.all([
    User.findById(userId).select('phoneVerified status role').lean(),
    Doctor.findOne({ userId }).select('_id approvalStatus consultationRateDayPaise consultationRateNightPaise').lean(),
  ]);
  const doctorId = doctor ? String(doctor._id) : null;
  const block = (code: OnlineBlockCode, status: number, message: string, path?: string): OnlineEligibility => ({
    ok: false, doctorId, code, status, message, ...(path ? { path } : {}),
  });
  if (!user || !doctor || user.role !== 'doctor' || user.status !== 'active') {
    return block(ERROR_CODE.ACCOUNT_INACTIVE, httpStatus.FORBIDDEN, 'Only an active doctor account can go online');
  }
  if (doctor.approvalStatus === 'suspended') return block(ERROR_CODE.SUSPENDED, httpStatus.FORBIDDEN, SUSPENDED_MESSAGE);
  if (!user.phoneVerified) return block(ERROR_CODE.PHONE_NOT_VERIFIED, httpStatus.FORBIDDEN, PHONE_MESSAGE);
  if (doctor.approvalStatus !== 'approved') return block(ERROR_CODE.NOT_APPROVED, httpStatus.FORBIDDEN, NOT_APPROVED_MESSAGE);
  if (!(await consentService.hasCurrentRecordingConsent(userId))) {
    return block(ERROR_CODE.CONSENT_REQUIRED, httpStatus.FORBIDDEN, 'Accept the call recording consent before going online', RECORDING_CONSENT_REQUIRED_PATH);
  }
  // Rates are written only by an admin (approval or direct set), so a complete pair is approved.
  if (doctor.consultationRateDayPaise == null || doctor.consultationRateNightPaise == null) {
    return block(ERROR_CODE.RATES_NOT_APPROVED, httpStatus.UNPROCESSABLE_ENTITY, RATES_NOT_APPROVED_MESSAGE);
  }
  return { ok: true, doctorId: String(doctor._id) };
};

/** PUT /doctor/availability: the same rule, as an error. */
export const assertOnlineEligible = async (userId: string): Promise<string> => {
  const r = await checkOnlineEligibility(userId);
  if (!r.ok) throw new AppError(r.status, r.message, '', r.path, r.code);
  return r.doctorId;
};

/** Called by the availability endpoint before setting Doctor.isOnline = true. */
export const assertDoctorMayGoOnline = async (actor: { userId: string }): Promise<void> => {
  // The doctor is found by the authenticated user id, never by an id from the request.
  const user = await User.findById(actor.userId).select('phoneVerified').lean();
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  if (!user.phoneVerified) throw new AppError(httpStatus.FORBIDDEN, PHONE_MESSAGE);
};

/** Called before a doctor submits a verification attempt. 403 until the phone is verified. */
export const assertDoctorPhoneVerified = assertDoctorMayGoOnline;

/** Called by the verification service before an admin approves a doctor. */
export const assertDoctorMayBeApproved = async (doctorId: string): Promise<void> => {
  const doctor = await Doctor.findById(doctorId).select('userId').lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const user = await User.findById(doctor.userId).select('phoneVerified').lean();
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');
  if (!user.phoneVerified) {
    throw new AppError(httpStatus.CONFLICT, `Cannot approve: the doctor's ${PHONE_MESSAGE.toLowerCase()}`);
  }
};
