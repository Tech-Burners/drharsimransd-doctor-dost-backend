// Role-shaped call views for GET /calls and GET /calls/:id.
//
// Patient: the counterpart doctor (name, avatar, specialty), the patient's own rating, and
// only what the patient was charged (chargedPaise) plus any refund from the ledger. Never
// the commission or the doctor's net: those are between the platform and the doctor.
// Doctor: the counterpart patient (name, avatar, age, gender), the call's payoutMode snapshot,
// the money split of the call (null commission and net for a retainer-mode call),
// and the rating left on it (as the doctor's own review list shows it: not hidden, first
// name or "Patient"). Admin: everything, both parties.
import { Types } from 'mongoose';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Rating } from '../rating/rating.model';
import { reviewerNameOf } from '../rating/rating.service';
import { RATING_PATIENT_DISPLAY } from '../rating/rating.constants';
import { WalletLedger } from '../wallet/walletLedger.model';
import { refundKey } from '../refund/refund.service';
import { ageInYears } from '../../../shared/time';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { doctorCanSeePhotos } from '../callPhoto/callPhoto.access';

export type CallViewer = { userId: string; role?: string };

export interface CallRow {
  _id: Types.ObjectId | string;
  patientId: Types.ObjectId | string;
  doctorId: Types.ObjectId | string;
  status: string;
  endReason: string | null;
  timeSlot: string;
  isUrgent: boolean;
  ratePaisePerMin: number;
  maxAffordableSeconds: number;
  startedAt: Date | null;
  answeredAt: Date | null;
  endedAt: Date | null;
  durationSeconds: number;
  billedMinutes: number;
  isFreeShortCall: boolean;
  grossPaise: number;
  commissionPaise: number;
  netPaise: number;
  payoutModeSnapshot?: 'commission' | 'retainer' | null;
  prescriptionStatus: string;
  prescriptionDeadlineAt: Date | null;
  photoCount?: number;
  createdAt: Date;
}

type UserLite = { _id: unknown; name?: string; profileImage?: string; gender?: string; dateOfBirth?: Date };
type RatingLite = {
  _id: unknown;
  callId: unknown;
  stars: number;
  comment: string;
  patientDisplay: string;
  isPublic: boolean;
  hiddenAt: Date | null;
  createdAt?: Date;
};

const byId = <T extends { _id: unknown }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));

const base = (c: CallRow) => ({
  id: String(c._id),
  status: c.status,
  endReason: c.endReason ?? null,
  timeSlot: c.timeSlot,
  isUrgent: c.isUrgent,
  ratePaisePerMin: c.ratePaisePerMin,
  startedAt: c.startedAt ?? null,
  answeredAt: c.answeredAt ?? null,
  endedAt: c.endedAt ?? null,
  durationSeconds: c.durationSeconds,
  billedMinutes: c.billedMinutes,
  isFreeShortCall: c.isFreeShortCall === true,
  prescriptionStatus: c.prescriptionStatus,
  photoCount: c.photoCount ?? 0,
  createdAt: c.createdAt,
});

const patientParty = (u: UserLite | undefined, id: unknown, now: Date) => ({
  id: String(id),
  name: u?.name ?? '',
  profileImage: u?.profileImage || null,
  age: ageInYears(u?.dateOfBirth, now),
  gender: u?.gender ?? null,
});

export const buildCallViews = async (viewer: CallViewer, rows: CallRow[], now: Date = new Date()) => {
  if (rows.length === 0) return [];
  const callIds = rows.map((c) => c._id);
  const isDoctor = viewer.role === 'doctor';
  // Anything that is not a doctor or an admin gets the patient view, the narrowest one
  // (scopeFor in call.service treats such an actor as the patient too).
  const isPatient = !isDoctor && viewer.role !== 'admin';

  const doctorIds = [...new Set(rows.map((c) => String(c.doctorId)))];
  const doctors = isDoctor
    ? []
    : await Doctor.find({ _id: { $in: doctorIds } }).select('userId specialty').lean();
  const patientIds = isPatient ? [] : [...new Set(rows.map((c) => String(c.patientId)))];
  const userIds = [...patientIds, ...doctors.map((d) => String(d.userId))];
  const users = userIds.length
    ? await User.find({ _id: { $in: userIds } }).select('name profileImage gender dateOfBirth').lean<UserLite[]>()
    : [];
  const ratings = await Rating.find({ callId: { $in: callIds } })
    .select('callId stars comment patientDisplay isPublic hiddenAt createdAt')
    .lean<RatingLite[]>();
  const refunds = isDoctor
    ? []
    : await WalletLedger.find({ idempotencyKey: { $in: rows.map((c) => refundKey(String(c._id))) } })
        .select('idempotencyKey amountPaise createdAt')
        .lean();

  // The doctor's access to a call's photos after the call is a platform setting.
  const photoAccessMode = isDoctor ? ((await PlatformSetting.findOne()) ?? new PlatformSetting()).callPhotoDoctorAccess : null;

  const userMap = byId(users);
  const doctorMap = byId(doctors);
  const ratingByCall = new Map(ratings.map((r) => [String(r.callId), r]));
  const refundByKey = new Map(refunds.map((r) => [r.idempotencyKey, r]));

  const doctorParty = (doctorId: unknown) => {
    const d = doctorMap.get(String(doctorId));
    const u = d ? userMap.get(String(d.userId)) : undefined;
    return {
      id: String(doctorId),
      name: u?.name ?? '',
      profileImage: u?.profileImage || null,
      specialty: d?.specialty ?? null,
    };
  };
  const refundOf = (c: CallRow) => {
    const r = refundByKey.get(refundKey(String(c._id)));
    return r ? { refundedPaise: r.amountPaise, refundedAt: (r as { createdAt?: Date }).createdAt ?? null } : null;
  };

  return rows.map((c) => {
    const rating = ratingByCall.get(String(c._id));
    if (isPatient) {
      return {
        ...base(c),
        chargedPaise: c.grossPaise,
        refund: refundOf(c),
        doctor: doctorParty(c.doctorId),
        myRating: rating
          ? {
              id: String(rating._id),
              stars: rating.stars,
              comment: rating.comment,
              isAnonymous: rating.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS,
              createdAt: rating.createdAt ?? null,
            }
          : null,
      };
    }
    if (isDoctor) {
      const patient = userMap.get(String(c.patientId));
      const visible = rating && rating.isPublic && !rating.hiddenAt ? rating : null;
      // Decision 52: the call's payout mode snapshot decides the split. A retainer-mode call
      // has no doctor share (the platform keeps 100%, decision 42), so the split is null; the
      // patient was still charged, so grossPaise stays. A call from before the snapshot
      // existed reads as commission, as in adminStats.
      const payoutMode = c.payoutModeSnapshot ?? 'commission';
      const isRetainer = payoutMode === 'retainer';
      return {
        ...base(c),
        payoutMode,
        grossPaise: c.grossPaise,
        commissionPaise: isRetainer ? null : c.commissionPaise,
        netPaise: isRetainer ? null : c.netPaise,
        prescriptionDeadlineAt: c.prescriptionDeadlineAt ?? null,
        photosAccessible: (c.photoCount ?? 0) > 0 && doctorCanSeePhotos(c, photoAccessMode!, now),
        patient: patientParty(patient, c.patientId, now),
        rating: visible
          ? {
              id: String(visible._id),
              stars: visible.stars,
              comment: visible.comment,
              isAnonymous: visible.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS,
              reviewerName: reviewerNameOf(visible.patientDisplay, patient?.name ?? ''),
              createdAt: visible.createdAt ?? null,
            }
          : null,
      };
    }
    return {
      ...base(c),
      maxAffordableSeconds: c.maxAffordableSeconds,
      grossPaise: c.grossPaise,
      commissionPaise: c.commissionPaise,
      netPaise: c.netPaise,
      prescriptionDeadlineAt: c.prescriptionDeadlineAt ?? null,
      refund: refundOf(c),
      patient: patientParty(userMap.get(String(c.patientId)), c.patientId, now),
      doctor: doctorParty(c.doctorId),
      rating: rating
        ? {
            id: String(rating._id),
            stars: rating.stars,
            comment: rating.comment,
            patientDisplay: rating.patientDisplay,
            isPublic: rating.isPublic,
            hiddenAt: rating.hiddenAt ?? null,
            createdAt: rating.createdAt ?? null,
          }
        : null,
    };
  });
};
