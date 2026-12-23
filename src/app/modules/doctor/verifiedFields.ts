// A doctor's verified identity fields (2026-12-23). The one place that decides whether the doctor
// may change them, used by every self-service write that can touch one:
//   PATCH /users/update-my-profile       name
//   PATCH /users/complete-doctor-profile name, qualification, speciality, registrationNumber,
//                                        medicalCouncil, certificate + signature uploads
//   PUT   /doctor/profile                qualification, specialty, registrationNumber, medicalCouncil
//
// Locked while a verification attempt is pending, once approved, and while suspended. Editable
// before the first submission and after a rejection (with no new attempt pending). Patients and
// admins are never checked here; an admin edits identity through PATCH /admin/doctors/:id/identity.
//
// Only a real change is refused: the same value sent again passes, so the other fields of the
// request still save. Any new certificate or signature upload counts as a change. The caller runs
// this BEFORE storing anything, so a refused request leaves no file behind.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import { User } from '../user/user.model';
import { USER_ROLE } from '../user/user.constants';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { VERIFICATION_STATUS } from '../doctorVerification/doctorVerification.constants';
import { Doctor } from './doctor.model';
import { DOCTOR_APPROVAL_STATUS } from './doctor.constants';
import { TDoctorApprovalStatus } from './doctor.interface';

export const VERIFIED_FIELDS = [
  'name',
  'registrationNumber',
  'medicalCouncil',
  'specialty',
  'qualification',
  'certificates',
  'signature',
] as const;
export type TVerifiedField = (typeof VERIFIED_FIELDS)[number];

export const VERIFIED_FIELD_LOCKED_MESSAGE =
  'These details were verified and cannot be changed while verification is pending or approved, or while the account is suspended. Contact support to change them.';

/** The proposed values (undefined = not in the request) and whether a new file was uploaded. */
export type TVerifiedFieldChanges = {
  name?: string;
  registrationNumber?: string;
  medicalCouncil?: string;
  specialty?: string | null;
  qualification?: string;
  certificateUpload?: boolean;
  signatureUpload?: boolean;
};

type TDoctorLike = { _id: Types.ObjectId; approvalStatus: TDoctorApprovalStatus };

/** True while verification is pending or approved, or while suspended. */
export const isIdentityLocked = async (doctor: TDoctorLike): Promise<boolean> => {
  if (
    doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.APPROVED ||
    doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED
  ) {
    return true;
  }
  // approvalStatus 'pending' is also the default before any submission: the attempt decides.
  return Boolean(
    await DoctorVerification.exists({ doctorId: doctor._id, status: VERIFICATION_STATUS.PENDING }),
  );
};

/** The fields the doctor app shows read-only (GET /doctor/me). */
export const lockedFieldsOf = async (doctor: TDoctorLike): Promise<TVerifiedField[]> =>
  (await isIdentityLocked(doctor)) ? [...VERIFIED_FIELDS] : [];

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim() === (b ?? '').trim();

/**
 * Throw 409 verified_field_locked (errorSources: one per field) when the request really changes a
 * locked field. No-op for a non-doctor, a doctor without a profile yet, or an unlocked doctor.
 */
export const assertVerifiedFieldsUnchanged = async (userId: string, changes: TVerifiedFieldChanges) => {
  const user = await User.findById(userId).select('role name').lean();
  if (!user || user.role !== USER_ROLE.DOCTOR) return;
  const doctor = await Doctor.findOne({ userId })
    .select('approvalStatus registrationNumber medicalCouncil specialty qualification')
    .lean();
  if (!doctor || !(await isIdentityLocked(doctor))) return;

  const changed: TVerifiedField[] = [];
  if (changes.name !== undefined && !same(changes.name, user.name)) changed.push('name');
  if (changes.registrationNumber !== undefined && !same(changes.registrationNumber, doctor.registrationNumber)) {
    changed.push('registrationNumber');
  }
  if (changes.medicalCouncil !== undefined && !same(changes.medicalCouncil, doctor.medicalCouncil)) {
    changed.push('medicalCouncil');
  }
  if (changes.specialty !== undefined && (changes.specialty ?? null) !== (doctor.specialty ?? null)) {
    changed.push('specialty');
  }
  if (changes.qualification !== undefined && !same(changes.qualification, doctor.qualification)) {
    changed.push('qualification');
  }
  if (changes.certificateUpload) changed.push('certificates');
  if (changes.signatureUpload) changed.push('signature');
  if (changed.length === 0) return;

  const err = new AppError(httpStatus.CONFLICT, VERIFIED_FIELD_LOCKED_MESSAGE, '', changed[0], ERROR_CODE.VERIFIED_FIELD_LOCKED);
  err.fields = changed;
  throw err;
};
