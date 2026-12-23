// Doctor self-service and public list (Phase 8) + admin payout-mode (Phase 9 Task 9.8) + admin
// rates for every doctor (client, 2026-12-15: doctors propose, the admin approves).
// Self-service ownership resolves Doctor by authenticated user id — never from body/query/path.
// Admin writes target Doctor by path id; payoutMode itself is never doctor-self-service.
import httpStatus from 'http-status';
import { ClientSession, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { Doctor } from './doctor.model';
import { DOCTOR_APPROVAL_STATUS, DOCTOR_PAYOUT_MODE, DOCTOR_SPECIALTY } from './doctor.constants';
import { TDoctorPayoutMode } from './doctor.interface';
import { assertOnlineEligible } from './doctor.gate';
import { presenceService } from '../presence/presence.service';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { retainerService } from './retainer.service';
import { User } from '../user/user.model';
import { Call } from '../call/call.model';
import { CALL_STATUS } from '../call/call.constants';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { DOCTOR_EARNING_STATUS } from '../doctorEarning/doctorEarning.constants';
import { istDayRange, istMonthRanges } from '../../../shared/time';
import { PatientFavourite } from '../favourite/favourite.model';
import { RateRequest } from '../rateRequest/rateRequest.model';
import { RATE_REQUEST_STATUS } from '../rateRequest/rateRequest.constants';
import { toRateRequestView } from '../rateRequest/rateRequest.view';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { DOCTOR_DOCUMENT_URL_TTL_SECONDS, doctorDocumentService } from './doctorDocument.service';
import { assertVerifiedFieldsUnchanged, lockedFieldsOf } from './verifiedFields';

export { RATES_NOT_APPROVED_MESSAGE, SUSPENDED_MESSAGE } from './doctor.gate';

type Actor = { userId: string; role: string };

type PopulatedUser = { name?: string; profileImage?: string } | null;


const doctorOf = async (actor: Actor) => {
  const doctor = await Doctor.findOne({ userId: actor.userId });
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor profile not found');
  return doctor;
};

export type UpdateRatesInput = {
  consultationRateDayPaise: number;
  consultationRateNightPaise: number;
};

/**
 * Write the day/night rates and audit them. Snapshots on existing Calls are never touched.
 * Appends SettingChangeLog rows only for fields whose value actually changes; changedBy is
 * always the admin (the admin controls every doctor's rates, client decision 2026-12-15).
 * With a session, both writes join the caller's transaction (rate-request approval).
 */
export const applyRates = async (
  doctor: InstanceType<typeof Doctor>,
  input: UpdateRatesInput,
  changedBy: Types.ObjectId,
  session?: ClientSession,
) => {
  const changes: Array<{ field: string; oldValue: number | null; newValue: number }> = [];
  if (doctor.consultationRateDayPaise !== input.consultationRateDayPaise) {
    changes.push({
      field: 'consultationRateDayPaise',
      oldValue: doctor.consultationRateDayPaise,
      newValue: input.consultationRateDayPaise,
    });
  }
  if (doctor.consultationRateNightPaise !== input.consultationRateNightPaise) {
    changes.push({
      field: 'consultationRateNightPaise',
      oldValue: doctor.consultationRateNightPaise,
      newValue: input.consultationRateNightPaise,
    });
  }

  doctor.consultationRateDayPaise = input.consultationRateDayPaise;
  doctor.consultationRateNightPaise = input.consultationRateNightPaise;
  doctor.rateUpdatedAt = new Date();
  await doctor.save({ session });

  if (changes.length > 0) {
    await SettingChangeLog.insertMany(
      changes.map((c) => ({
        entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
        entityId: doctor._id,
        field: c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
        changedBy,
      })),
      { session },
    );
  }

  return {
    consultationRateDayPaise: doctor.consultationRateDayPaise,
    consultationRateNightPaise: doctor.consultationRateNightPaise,
    rateUpdatedAt: doctor.rateUpdatedAt,
    changed: changes.length > 0,
  };
};

export const RATES_BY_REQUEST_MESSAGE =
  'Rates are approved by the admin. Propose new rates with POST /doctor/rate-requests.';

/**
 * PUT /doctor/rates no longer changes anything (client decision 2026-12-15: the admin
 * controls every doctor's rates). 403 pointing at POST /doctor/rate-requests, for every
 * payout mode, so an old app build cannot set a rate by itself.
 */
const updateRates = async (actor: Actor) => {
  await doctorOf(actor);
  throw new AppError(httpStatus.FORBIDDEN, RATES_BY_REQUEST_MESSAGE);
};

/**
 * Admin: set any doctor's day and night rates directly (retainer or commission). Applies to
 * calls started afterwards (each call snapshots its rate at start). A pending rate request of
 * the doctor is left as it is for the admin to decide. Audited (changedBy = admin).
 */
const adminUpdateRates = async (actor: Actor, doctorId: string, input: UpdateRatesInput) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }
  const doctor = await Doctor.findById(doctorId);
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const out = await applyRates(doctor, input, new Types.ObjectId(actor.userId));
  return { id: String(doctor._id), ...out };
};

export type UpdateProfileInput = {
  bio?: string;
  qualification?: string;
  specialty?: string | null;
  registrationNumber?: string;
  medicalCouncil?: string;
  experienceYears?: number;
  languagesSpoken?: string[];
  conditionsTreated?: string[];
  isAvailableForUrgentCalls?: boolean;
  preferredPayout?: 'bank' | 'upi' | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  bankName?: string | null;
  bankIfsc?: string | null;
  upiId?: string | null;
};

const maskAccount = (v: string | null | undefined) =>
  v ? `${'*'.repeat(Math.max(v.length - 4, 0))}${v.slice(-4)}` : v ?? null;

const emptyToNull = (v: string | null | undefined) => {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const t = v.trim();
  return t === '' ? null : t;
};

/** Own-profile view: never pan; bank account number masked (same idea as withdrawal snapshots). */
const toOwnProfileView = async (doctor: InstanceType<typeof Doctor>) => ({
  bio: doctor.bio,
  qualification: doctor.qualification,
  specialty: doctor.specialty,
  registrationNumber: doctor.registrationNumber,
  medicalCouncil: doctor.medicalCouncil,
  experienceYears: doctor.experienceYears,
  languagesSpoken: doctor.languagesSpoken,
  conditionsTreated: doctor.conditionsTreated,
  isAvailableForUrgentCalls: doctor.isAvailableForUrgentCalls,
  preferredPayout: doctor.preferredPayout,
  bankAccountName: doctor.bankAccountName,
  bankAccountNumber: maskAccount(doctor.bankAccountNumber),
  bankName: doctor.bankName,
  bankIfsc: doctor.bankIfsc,
  upiId: doctor.upiId,
  // Private documents (uploaded through complete-doctor-profile): storage keys, plus short-lived
  // signed URLs for the doctor to view them. A legacy public path gets no URL until migrated.
  certificatePath: doctor.certificatePath,
  signaturePath: doctor.signaturePath,
  certificateUrl: await doctorDocumentService.signedUrl(doctor.certificatePath),
  signatureUrl: await doctorDocumentService.signedUrl(doctor.signaturePath),
  documentUrlExpiresInSeconds: DOCTOR_DOCUMENT_URL_TTL_SECONDS,
});

/**
 * Partial profile update for the authenticated doctor. Does not touch rates, approval,
 * presence, commission, payoutMode, ratings, pan, or media paths.
 */
const updateProfile = async (actor: Actor, input: UpdateProfileInput) => {
  const doctor = await doctorOf(actor);
  // Verified identity fields (verifiedFields.ts): a real change while locked is 409, nothing saved.
  await assertVerifiedFieldsUnchanged(actor.userId, {
    qualification: input.qualification,
    specialty: input.specialty,
    registrationNumber: input.registrationNumber,
    medicalCouncil: input.medicalCouncil,
  });

  if (input.bio !== undefined) doctor.bio = input.bio;
  if (input.qualification !== undefined) doctor.qualification = input.qualification;
  if (input.specialty !== undefined) doctor.specialty = input.specialty as typeof doctor.specialty;
  if (input.registrationNumber !== undefined) doctor.registrationNumber = input.registrationNumber;
  if (input.medicalCouncil !== undefined) doctor.medicalCouncil = input.medicalCouncil;
  if (input.experienceYears !== undefined) doctor.experienceYears = input.experienceYears;
  if (input.languagesSpoken !== undefined) doctor.languagesSpoken = input.languagesSpoken;
  if (input.conditionsTreated !== undefined) doctor.conditionsTreated = input.conditionsTreated;
  if (input.isAvailableForUrgentCalls !== undefined) {
    doctor.isAvailableForUrgentCalls = input.isAvailableForUrgentCalls;
  }
  if (input.preferredPayout !== undefined) doctor.preferredPayout = input.preferredPayout;

  const bankAccountName = emptyToNull(input.bankAccountName);
  if (bankAccountName !== undefined) doctor.bankAccountName = bankAccountName;
  const bankAccountNumber = emptyToNull(input.bankAccountNumber);
  if (bankAccountNumber !== undefined) doctor.bankAccountNumber = bankAccountNumber;
  const bankName = emptyToNull(input.bankName);
  if (bankName !== undefined) doctor.bankName = bankName;
  const bankIfsc = emptyToNull(input.bankIfsc);
  if (bankIfsc !== undefined) doctor.bankIfsc = bankIfsc;
  const upiId = emptyToNull(input.upiId);
  if (upiId !== undefined) doctor.upiId = upiId;

  await doctor.save();
  return toOwnProfileView(doctor);
};

/**
 * Go online / offline via presenceService (Redis truth + Mongo cache). Online requires
 * phone gate, both rates and the recording consent, checked before any presence write. A payout
 * destination is NOT needed to go online (decision 53): POST /doctor/withdrawals asks for it.
 */
const setAvailability = async (actor: Actor, input: { isOnline: boolean }) => {
  const doctor = await doctorOf(actor);
  const doctorId = String(doctor._id);

  if (input.isOnline) {
    // The same rule as the socket connect and the heartbeat revival (doctor.gate.ts).
    await assertOnlineEligible(actor.userId);

    const onlineId = await presenceService.goOnline(actor.userId);
    if (!onlineId) {
      // Gate already checked phone; a null here means account/role state rejected by presence.
      throw new AppError(httpStatus.FORBIDDEN, 'Unable to go online right now');
    }
  } else {
    await presenceService.goOffline(doctorId);
  }

  return { isOnline: await presenceService.isOnline(doctorId) };
};

/**
 * Patient-facing public card. No PAN, bank, UPI, commission, approval internals, or user PII.
 * isFavourite: whether the signed-in patient favourited the doctor (false for anyone else).
 */
export const toPublicDoctorView = (
  doctor: InstanceType<typeof Doctor> | Record<string, unknown>,
  favouriteIds: Set<string> = new Set(),
  consultations: Map<string, number> = new Map(),
) => {
  const row = doctor as InstanceType<typeof Doctor> & { userId?: PopulatedUser | Types.ObjectId };
  const user = row.userId && typeof row.userId === 'object' && !(row.userId instanceof Types.ObjectId)
    ? (row.userId as PopulatedUser)
    : null;

  return {
    id: String(row._id),
    name: user?.name ?? '',
    profileImage: user?.profileImage ?? '',
    bio: row.bio,
    qualification: row.qualification,
    specialty: row.specialty,
    registrationNumber: row.registrationNumber,
    medicalCouncil: row.medicalCouncil,
    experienceYears: row.experienceYears,
    languagesSpoken: row.languagesSpoken,
    conditionsTreated: row.conditionsTreated,
    isAvailableForUrgentCalls: row.isAvailableForUrgentCalls,
    consultationRateDayPaise: row.consultationRateDayPaise,
    consultationRateNightPaise: row.consultationRateNightPaise,
    isOnline: row.isOnline,
    // Reviews are private to the doctor and admin until an admin makes them public; the
    // aggregate is part of the reviews, so it is withheld the same way.
    reviewsPublic: row.reviewsPublic === true,
    ratingAvg: row.reviewsPublic === true ? row.ratingAvg : null,
    ratingCount: row.reviewsPublic === true ? row.ratingCount : null,
    isFavourite: favouriteIds.has(String(row._id)),
    consultationsCount: consultations.get(String(row._id)) ?? 0,
  };
};

/**
 * Public consultation count per doctor: charged calls that ended normally or for low balance
 * (free short calls, missed, rejected and failed calls are not consultations). A later refund
 * does not un-count it: the consultation took place. Uses the { doctorId, status } index.
 */
export const consultationsCountOf = async (doctorIds: Types.ObjectId[]): Promise<Map<string, number>> => {
  if (doctorIds.length === 0) return new Map();
  const rows = await Call.aggregate<{ _id: Types.ObjectId; n: number }>([
    {
      $match: {
        doctorId: { $in: doctorIds },
        status: { $in: [CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE] },
        isFreeShortCall: { $ne: true },
        grossPaise: { $gt: 0 },
      },
    },
    { $group: { _id: '$doctorId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * ?search: case-insensitive substring of the doctor's name (User.name, through the
 * { role, name } index) or specialty (the enum values, "general physician" matches
 * general_physician). Returns the extra $or condition, or null when nothing can match.
 */
const searchCondition = async (text: string): Promise<Record<string, unknown> | null> => {
  const re = new RegExp(escapeRegex(text.trim()), 'i');
  const [users, specialties] = await Promise.all([
    User.find({ role: 'doctor', name: re }).select('_id').lean(),
    Promise.resolve(Object.values(DOCTOR_SPECIALTY).filter((s) => re.test(s) || re.test(s.replace(/_/g, ' ')))),
  ]);
  const or: Record<string, unknown>[] = [];
  if (users.length) or.push({ userId: { $in: users.map((u) => u._id) } });
  if (specialties.length) or.push({ specialty: { $in: specialties } });
  return or.length ? { $or: or } : null;
};

/** Which of these doctors the viewer favourited. Only a signed-in patient has favourites. */
const favouriteIdsOf = async (viewer: Actor | undefined, doctorIds: Types.ObjectId[]) => {
  if (!viewer || viewer.role !== 'patient' || doctorIds.length === 0) return new Set<string>();
  const rows = await PatientFavourite.find({ patientId: new Types.ObjectId(viewer.userId), doctorId: { $in: doctorIds } })
    .select('doctorId')
    .lean();
  return new Set(rows.map((r) => String(r.doctorId)));
};

export type ListPublicInput = {
  search?: string;
  specialty?: string;
  online?: 'true' | 'false';
  page: number;
  limit: number;
};

/**
 * Approved, non-deleted doctors for patients. Soft-delete plugin excludes deleted rows.
 * Filters: specialty, online (Mongo isOnline cache). Sort: public rating desc. A doctor whose
 * reviews are not public sorts as unrated, so the order cannot leak a private rating.
 */
const listPublic = async (input: ListPublicInput, viewer?: Actor) => {
  const page = input.page;
  const limit = input.limit;
  const filter: Record<string, unknown> = {
    approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED,
  };
  if (input.specialty !== undefined) filter.specialty = input.specialty;
  if (input.online !== undefined) filter.isOnline = input.online === 'true';
  if (input.search) {
    const cond = await searchCondition(input.search);
    if (!cond) return { rows: [], meta: { page, limit, total: 0, totalPage: 1 } };
    Object.assign(filter, cond);
  }

  const [total, ordered] = await Promise.all([
    Doctor.countDocuments(filter),
    Doctor.aggregate<{ _id: Types.ObjectId }>([
      { $match: { ...filter, isDeleted: { $ne: true } } },
      { $addFields: { _publicRating: { $cond: [{ $eq: ['$reviewsPublic', true] }, '$ratingAvg', 0] } } },
      { $sort: { _publicRating: -1, _id: 1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $project: { _id: 1 } },
    ]),
  ]);
  const ids = ordered.map((r) => r._id);
  const docs = await Doctor.find({ _id: { $in: ids } })
    .populate('userId', 'name profileImage')
    .lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const rows = ids.map((id) => byId.get(String(id))).filter((d) => d !== undefined);
  const [favourites, consultations] = await Promise.all([favouriteIdsOf(viewer, ids), consultationsCountOf(ids)]);

  return {
    rows: rows.map((r) => toPublicDoctorView(r as InstanceType<typeof Doctor>, favourites, consultations)),
    meta: { page, limit, total, totalPage: Math.max(1, Math.ceil(total / limit)) },
  };
};

/** Public detail. Missing, unapproved, or soft-deleted → 404 (same shape; no existence leak). */
const getPublicById = async (doctorId: string, viewer?: Actor) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }

  const doctor = await Doctor.findOne({
    _id: doctorId,
    approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED,
  })
    .populate('userId', 'name profileImage')
    .lean();

  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const id = doctor._id as Types.ObjectId;
  const [favourites, consultations] = await Promise.all([favouriteIdsOf(viewer, [id]), consultationsCountOf([id])]);
  return toPublicDoctorView(doctor as InstanceType<typeof Doctor>, favourites, consultations);
};

/**
 * Admin: set Doctor.payoutMode (commission | retainer), at onboarding or later. Affects calls
 * STARTED after the change (each call snapshots the mode) and withdrawal eligibility — never
 * rewrites existing earnings or withdrawal requests. Opens/closes the retainer period.
 * SettingChangeLog only when the value actually changes. Doctor + audit in one session.
 */
const updatePayoutMode = async (
  actor: Actor,
  doctorId: string,
  payoutMode: TDoctorPayoutMode,
) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }
  if (
    payoutMode !== DOCTOR_PAYOUT_MODE.COMMISSION &&
    payoutMode !== DOCTOR_PAYOUT_MODE.RETAINER
  ) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid payout mode');
  }

  return runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');

    const oldValue = doctor.payoutMode as TDoctorPayoutMode;
    if (oldValue !== payoutMode) {
      const before = doctor.toObject();
      doctor.payoutMode = payoutMode;
      await doctor.save({ session });
      // Retainer segment bookkeeping (counters are never reset here).
      await retainerService.onModeChange(session, before, oldValue, payoutMode, new Date());
      await SettingChangeLog.create(
        [
          {
            entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
            entityId: doctor._id,
            field: 'payoutMode',
            oldValue,
            newValue: payoutMode,
            changedBy: new Types.ObjectId(actor.userId),
          },
        ],
        { session },
      );
    }

    return {
      id: String(doctor._id),
      payoutMode: doctor.payoutMode,
      changed: oldValue !== payoutMode,
    };
  });
};

/**
 * Admin: turn public visibility of one doctor's reviews on or off (client decision: intended
 * after ~50 reviews; the admin decides, the server does not enforce a count). Audited.
 */
const updateReviewsVisibility = async (actor: Actor, doctorId: string, reviewsPublic: boolean) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }
  return runInTransaction(async (session) => {
    const doctor = await Doctor.findById(doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');

    const oldValue = doctor.reviewsPublic === true;
    if (oldValue !== reviewsPublic) {
      await Doctor.updateOne({ _id: doctor._id }, { $set: { reviewsPublic } }, { session });
      await SettingChangeLog.create(
        [
          {
            entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
            entityId: doctor._id,
            field: 'reviewsPublic',
            oldValue,
            newValue: reviewsPublic,
            changedBy: new Types.ObjectId(actor.userId),
          },
        ],
        { session },
      );
    }
    return {
      id: String(doctor._id),
      reviewsPublic,
      ratingCount: doctor.ratingCount,
      changed: oldValue !== reviewsPublic,
    };
  });
};

// Calls that connected and closed normally. Failed / missed / rejected calls are not counted.
const COUNTED_CALL_STATUSES = [CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE];
// An earning still owed or already paid. Forfeited and reversed rows earned nothing.
const EARNED_STATUSES = [
  DOCTOR_EARNING_STATUS.HELD,
  DOCTOR_EARNING_STATUS.RELEASED,
  DOCTOR_EARNING_STATUS.WITHDRAWN,
];

/**
 * Earnings follow each call's payout mode snapshot (decision 52): a commission-mode call has an
 * earning row, a retainer-mode call has none. So a period's earnings are the net of its rows
 * (held, released or withdrawn), whatever the doctor's mode is now. null only when the doctor is
 * on retainer now AND the period has no earning row at all (no commission-mode call earned in
 * it); a commission doctor with nothing earned sees 0.
 */
const periodEarnings = (isRetainer: boolean, agg: { net: number; rows: number } | undefined): number | null =>
  isRetainer && !(agg && agg.rows > 0) ? null : agg?.net ?? 0;

/** Sums the net of earned rows and counts every row (any status) of the period. */
const EARNINGS_GROUP_FIELDS = {
  net: { $sum: { $cond: [{ $in: ['$status', EARNED_STATUSES] }, '$netPaise', 0] } },
  rows: { $sum: 1 },
};

/**
 * GET /doctor/me: everything the doctor app's home screen needs in one call. "Today" is
 * the IST calendar day. Calls and minutes count calls that ended today; earnings follow
 * periodEarnings above, from the earning rows created today.
 */
const getMe = async (actor: Actor, now: Date = new Date()) => {
  const doctor = await doctorOf(actor);
  const user = await User.findById(actor.userId)
    .select('name email phone phoneVerified emailVerified profileImage gender dateOfBirth')
    .lean();
  if (!user) throw new AppError(httpStatus.NOT_FOUND, 'User not found');

  const { start, end, day } = istDayRange(now);
  const [callAgg] = await Call.aggregate<{ calls: number; billedMinutes: number; talkSeconds: number }>([
    {
      $match: {
        doctorId: doctor._id,
        status: { $in: COUNTED_CALL_STATUSES },
        endedAt: { $gte: start, $lt: end },
      },
    },
    {
      $group: {
        _id: null,
        calls: { $sum: 1 },
        billedMinutes: { $sum: '$billedMinutes' },
        talkSeconds: { $sum: '$durationSeconds' },
      },
    },
  ]);

  const isRetainer = doctor.payoutMode === DOCTOR_PAYOUT_MODE.RETAINER;
  const pending = await RateRequest.findOne({ doctorId: doctor._id, status: RATE_REQUEST_STATUS.PENDING }).lean();
  // The latest verification attempt (attempts are a history: a rejected doctor may reapply).
  const attempt = await DoctorVerification.findOne({ doctorId: doctor._id })
    .sort({ attemptNo: -1, submittedAt: -1 })
    .select('status attemptNo submittedAt reviewedAt rejectionReason rejectionNote resubmissionAllowed')
    .lean();
  const [earnAgg] = await DoctorEarning.aggregate<{ net: number; rows: number }>([
    { $match: { doctorId: doctor._id, createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: null, ...EARNINGS_GROUP_FIELDS } },
  ]);
  const earningsPaise = periodEarnings(isRetainer, earnAgg);

  return {
    id: String(doctor._id),
    userId: String(user._id),
    name: user.name ?? '',
    email: user.email,
    phone: user.phone || null,
    phoneVerified: Boolean(user.phoneVerified),
    emailVerified: Boolean(user.emailVerified),
    profileImage: user.profileImage || null,
    gender: user.gender ?? null,
    dateOfBirth: user.dateOfBirth ?? null,
    profile: await toOwnProfileView(doctor),
    rates: {
      consultationRateDayPaise: doctor.consultationRateDayPaise,
      consultationRateNightPaise: doctor.consultationRateNightPaise,
      rateUpdatedAt: doctor.rateUpdatedAt,
      // The rates above are the approved ones: only an admin writes them.
      approved: doctor.consultationRateDayPaise != null && doctor.consultationRateNightPaise != null,
      pendingRequest: pending ? toRateRequestView(pending) : null,
    },
    payoutMode: doctor.payoutMode,
    approvalStatus: doctor.approvalStatus,
    verification: attempt
      ? {
          status: attempt.status,
          attemptNo: attempt.attemptNo,
          submittedAt: attempt.submittedAt ?? null,
          decidedAt: attempt.status === 'pending' ? null : attempt.reviewedAt ?? null,
          rejectionReason: attempt.status === 'rejected' ? attempt.rejectionReason ?? null : null,
          rejectionNote: attempt.status === 'rejected' ? attempt.rejectionNote ?? null : null,
          resubmissionAllowed: attempt.status === 'rejected' ? attempt.resubmissionAllowed !== false : null,
        }
      : {
          // No attempt on file. A doctor approved without one (set up before verification
          // attempts existed) reads as approved, so the app does not ask them to verify.
          status: doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.APPROVED ? 'approved' : 'none',
          attemptNo: null,
          submittedAt: null,
          decidedAt: null,
          rejectionReason: null,
          rejectionNote: null,
          resubmissionAllowed: null,
        },
    // Verified identity fields the app shows read-only: all of them while verification is pending
    // or approved, or while suspended; [] otherwise. A change is refused with 409 verified_field_locked.
    lockedFields: await lockedFieldsOf(doctor),
    suspended: doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED,
    suspension:
      doctor.approvalStatus === DOCTOR_APPROVAL_STATUS.SUSPENDED
        ? { suspendedAt: doctor.suspension?.suspendedAt ?? null, reason: doctor.suspension?.reason ?? null }
        : null,
    // The current retainer period (null on commission), as the admin usage computes it.
    retainerUsage: await retainerService.getOwnUsage(doctor._id, now),
    isOnline: doctor.isOnline,
    ratingAvg: doctor.ratingAvg,
    ratingCount: doctor.ratingCount,
    reviewsPublic: doctor.reviewsPublic,
    today: {
      date: day,
      calls: callAgg?.calls ?? 0,
      billedMinutes: callAgg?.billedMinutes ?? 0,
      talkSeconds: callAgg?.talkSeconds ?? 0,
      earningsPaise,
    },
  };
};

/**
 * GET /doctor/earnings/monthly (decision 51): the last `months` IST calendar months, oldest
 * first, the current month included (so far). Same rules as the /doctor/me "today" block:
 * calls and minutes count calls that ended in the month (completed or ended for low balance,
 * free short calls included); net earnings are the month's earning rows that are held,
 * released or withdrawn (forfeited and reversed rows earned nothing). Earnings follow the call's
 * payout mode snapshot (periodEarnings): on retainer, a month shows null only when it has no
 * earning from a commission-mode call.
 */
const getMonthlyEarnings = async (actor: Actor, months: number, now: Date = new Date()) => {
  const doctor = await doctorOf(actor);
  const ranges = istMonthRanges(now, months);
  const boundaries = [...ranges.map((r) => r.start), ranges[ranges.length - 1].end];
  const from = boundaries[0];
  const to = boundaries[boundaries.length - 1];
  const isRetainer = doctor.payoutMode === DOCTOR_PAYOUT_MODE.RETAINER;

  const [callBuckets, earnBuckets] = await Promise.all([
    Call.aggregate<{ _id: Date; calls: number; billedMinutes: number; talkSeconds: number }>([
      { $match: { doctorId: doctor._id, status: { $in: COUNTED_CALL_STATUSES }, endedAt: { $gte: from, $lt: to } } },
      {
        $bucket: {
          groupBy: '$endedAt',
          boundaries,
          output: {
            calls: { $sum: 1 },
            billedMinutes: { $sum: { $ifNull: ['$billedMinutes', 0] } },
            talkSeconds: { $sum: { $ifNull: ['$durationSeconds', 0] } },
          },
        },
      },
    ]),
    DoctorEarning.aggregate<{ _id: Date; net: number; rows: number }>([
      { $match: { doctorId: doctor._id, createdAt: { $gte: from, $lt: to } } },
      { $bucket: { groupBy: '$createdAt', boundaries, output: EARNINGS_GROUP_FIELDS } },
    ]),
  ]);
  const callsAt = new Map(callBuckets.map((b) => [new Date(b._id).getTime(), b]));
  const earnAt = new Map(earnBuckets.map((b) => [new Date(b._id).getTime(), b]));

  return {
    payoutMode: doctor.payoutMode,
    timezone: 'Asia/Kolkata',
    months: ranges.map((r) => {
      const c = callsAt.get(r.start.getTime());
      return {
        month: r.month,
        calls: c?.calls ?? 0,
        billedMinutes: c?.billedMinutes ?? 0,
        talkSeconds: c?.talkSeconds ?? 0,
        netEarningsPaise: periodEarnings(isRetainer, earnAt.get(r.start.getTime())),
      };
    }),
  };
};

/**
 * Admin: one doctor (dashboard gap 9). The admin doctor list row, plus the profile, the private
 * documents by short-lived signed URL, the latest verification, the pending rate request and the
 * count of ended calls. Read only. The bank account number is masked, as on the doctor's own
 * profile; the full destination is on each withdrawal request, where it is needed.
 */
const getForAdmin = async (doctorId: string) => {
  if (!Types.ObjectId.isValid(doctorId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid doctor id');
  const doctor = await Doctor.findById(doctorId);
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  const [user, pending, latest, callsEnded] = await Promise.all([
    User.findById(doctor.userId).select('name email phone phoneVerified emailVerified status profileImage gender dateOfBirth createdAt').lean(),
    RateRequest.findOne({ doctorId: doctor._id, status: RATE_REQUEST_STATUS.PENDING }).lean(),
    DoctorVerification.findOne({ doctorId: doctor._id }).sort({ attemptNo: -1 }).lean(),
    Call.countDocuments({ doctorId: doctor._id, status: { $in: [CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE] } }),
  ]);
  const day = doctor.consultationRateDayPaise ?? null;
  const night = doctor.consultationRateNightPaise ?? null;
  return {
    id: String(doctor._id),
    userId: String(doctor.userId),
    name: user?.name ?? '',
    email: user?.email ?? null,
    phone: user?.phone || null,
    phoneVerified: Boolean(user?.phoneVerified),
    emailVerified: Boolean(user?.emailVerified),
    userStatus: user?.status ?? null,
    profileImage: user?.profileImage || null,
    gender: user?.gender ?? null,
    dateOfBirth: user?.dateOfBirth ?? null,
    approvalStatus: doctor.approvalStatus,
    suspension: doctor.suspension ?? null,
    payoutMode: doctor.payoutMode,
    isOnline: doctor.isOnline,
    lastOnlineAt: doctor.lastOnlineAt ?? null,
    commissionPercent: doctor.commissionPercent ?? null,
    ratingAvg: doctor.ratingAvg,
    ratingCount: doctor.ratingCount,
    reviewsPublic: doctor.reviewsPublic ?? false,
    rates: {
      consultationRateDayPaise: day,
      consultationRateNightPaise: night,
      approved: day != null && night != null,
      rateUpdatedAt: doctor.rateUpdatedAt ?? null,
      pendingRequest: pending ? toRateRequestView(pending) : null,
    },
    verification: latest
      ? {
          id: String(latest._id),
          attemptNo: latest.attemptNo,
          status: latest.status,
          submittedAt: latest.submittedAt,
          reviewedAt: latest.reviewedAt ?? null,
          rejectionReason: latest.rejectionReason ?? null,
        }
      : null,
    callsEnded,
    profile: await toOwnProfileView(doctor),
    createdAt: (doctor as unknown as { createdAt?: Date }).createdAt ?? null,
  };
};

export const doctorService = {
  getForAdmin,
  getMonthlyEarnings,
  getMe,
  updateRates,
  adminUpdateRates,
  updateProfile,
  setAvailability,
  listPublic,
  getPublicById,
  updatePayoutMode,
  updateReviewsVisibility,
};
