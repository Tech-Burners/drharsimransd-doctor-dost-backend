// Ratings (Phase 8). Aggregates live on Doctor.ratingAvg / ratingCount — never scan Ratings on list.
// Client decision (2026-12-15), replaces the old Q5 placeholder:
//  - Reviews are visible only to that doctor and the admin. An admin can turn on public
//    visibility per doctor (Doctor.reviewsPublic), intended after ~50 reviews.
//  - The reviewer is shown by first name only, or "Patient" when the patient opts for privacy.
//  - Only an admin can hide/remove a review. Nobody can edit or delete one after submit (no
//    such route exists, by design).
// Rating.isPublic keeps its Phase 8 meaning: "counted in the aggregate" (false only for legacy rows).
import httpStatus from 'http-status';
import { ClientSession, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { Call } from '../call/call.model';
import { CALL_STATUS } from '../call/call.constants';
import { Doctor } from '../doctor/doctor.model';
import { DOCTOR_APPROVAL_STATUS } from '../doctor/doctor.constants';
import { User } from '../user/user.model';
import { Rating } from './rating.model';
import { ANONYMOUS_REVIEWER_LABEL, RATING_PATIENT_DISPLAY } from './rating.constants';

type Actor = { userId: string; role?: string };

/** Atomic: add one public rating's stars into the Doctor cache. */
const applyRatingCreated = async (
  doctorId: Types.ObjectId,
  stars: number,
  session: ClientSession,
) => {
  await Doctor.updateOne(
    { _id: doctorId },
    [
      {
        $set: {
          ratingCount: { $add: [{ $ifNull: ['$ratingCount', 0] }, 1] },
          ratingAvg: {
            $let: {
              vars: {
                c: { $ifNull: ['$ratingCount', 0] },
                a: { $ifNull: ['$ratingAvg', 0] },
              },
              in: {
                $cond: [
                  { $eq: ['$$c', 0] },
                  stars,
                  {
                    $divide: [
                      { $add: [{ $multiply: ['$$a', '$$c'] }, stars] },
                      { $add: ['$$c', 1] },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    ],
    { session },
  );
};

/**
 * Atomic: remove one previously counted rating from the Doctor cache.
 * Guard ratingCount >= 1 so concurrent hides cannot drive the count negative.
 */
const applyRatingHidden = async (
  doctorId: Types.ObjectId,
  stars: number,
  session: ClientSession,
) => {
  await Doctor.updateOne(
    { _id: doctorId, ratingCount: { $gte: 1 } },
    [
      {
        $set: {
          ratingCount: { $subtract: ['$ratingCount', 1] },
          ratingAvg: {
            $cond: [
              { $lte: [{ $subtract: ['$ratingCount', 1] }, 0] },
              0,
              {
                $divide: [
                  { $subtract: [{ $multiply: ['$ratingAvg', '$ratingCount'] }, stars] },
                  { $subtract: ['$ratingCount', 1] },
                ],
              },
            ],
          },
        },
      },
    ],
    { session },
  );
};

/** First name only, or "Patient" when the patient opted for privacy or has no name on file. */
export const reviewerNameOf = (patientDisplay: string, fullName: string): string => {
  if (patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS) return ANONYMOUS_REVIEWER_LABEL;
  const first = fullName.trim().split(/\s+/).filter(Boolean)[0];
  return first ?? ANONYMOUS_REVIEWER_LABEL;
};

const toReviewView = (
  row: {
    _id: unknown;
    stars: number;
    comment: string;
    patientDisplay: string;
    createdAt?: Date;
  },
  patientName: string,
) => ({
  id: String(row._id),
  stars: row.stars,
  comment: row.comment,
  isAnonymous: row.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS,
  reviewerName: reviewerNameOf(row.patientDisplay, patientName),
  createdAt: row.createdAt ?? null,
});

const pageMeta = (query: { page: number; limit: number }, total: number) => ({
  page: query.page,
  limit: query.limit,
  total,
  totalPage: Math.max(1, Math.ceil(total / query.limit)),
});

/** Visible (not hidden) reviews of one doctor, newest first, with reviewer display applied. */
/**
 * Star counts { '1'..'5' } over the ratings that count (isPublic, not hidden): the same set as
 * ratingAvg / ratingCount. Shown to patients only while Doctor.reviewsPublic (decision 33).
 */
export const starBreakdownOf = async (doctorId: Types.ObjectId) => {
  const rows = await Rating.aggregate<{ _id: number; n: number }>([
    { $match: { doctorId, isPublic: true, hiddenAt: null } },
    { $group: { _id: '$stars', n: { $sum: 1 } } },
  ]);
  const out: Record<'1' | '2' | '3' | '4' | '5', number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  for (const r of rows) if (r._id >= 1 && r._id <= 5) out[String(r._id) as keyof typeof out] = r.n;
  return out;
};

export type ReviewSort = 'newest' | 'highest' | 'lowest';
export type ReviewQuery = { page: number; limit: number; stars?: number; sort?: ReviewSort };

// Ties broken by the newest review, then id, so paging is stable.
const REVIEW_SORT: Record<ReviewSort, Record<string, 1 | -1>> = {
  newest: { createdAt: -1, _id: -1 },
  highest: { stars: -1, createdAt: -1, _id: -1 },
  lowest: { stars: 1, createdAt: -1, _id: -1 },
};

const visibleReviewsOf = async (doctorId: Types.ObjectId, query: ReviewQuery) => {
  const filter: Record<string, unknown> = { doctorId, isPublic: true, hiddenAt: null };
  if (query.stars !== undefined) filter.stars = query.stars;
  const [total, rows] = await Promise.all([
    Rating.countDocuments(filter),
    Rating.find(filter)
      .sort(REVIEW_SORT[query.sort ?? 'newest'])
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select('stars comment patientDisplay patientId createdAt')
      .lean(),
  ]);

  const patientIds = [...new Set(rows.map((r) => String(r.patientId)))];
  const patients = await User.find({ _id: { $in: patientIds } })
    .select('name')
    .lean();
  const nameById = new Map(patients.map((p) => [String(p._id), p.name ?? '']));

  return {
    rows: rows.map((r) => toReviewView(r, nameById.get(String(r.patientId)) ?? '')),
    total,
  };
};

/**
 * Patient rates their own completed, non-free call. Once per call (unique callId). The patient
 * may opt for privacy (`anonymous: true`), shown as "Patient"; otherwise first name only.
 */
const create = async (
  actor: Actor,
  callId: string,
  input: { stars: number; comment?: string; anonymous?: boolean },
) => {
  if (!Types.ObjectId.isValid(callId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  }

  return runInTransaction(async (session) => {
    const call = await Call.findById(callId).session(session);
    if (!call || String(call.patientId) !== actor.userId) {
      throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
    }
    if (call.status !== CALL_STATUS.COMPLETED) {
      throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Only completed calls can be rated');
    }
    if (call.isFreeShortCall) {
      throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Free short calls cannot be rated');
    }

    try {
      const [created] = await Rating.create(
        [
          {
            callId: call._id,
            patientId: call.patientId,
            doctorId: call.doctorId,
            stars: input.stars,
            comment: input.comment ?? '',
            // isPublic = counted in the aggregate. Who may SEE it is Doctor.reviewsPublic.
            isPublic: true,
            patientDisplay: input.anonymous === true
              ? RATING_PATIENT_DISPLAY.ANONYMOUS
              : RATING_PATIENT_DISPLAY.FIRST_NAME,
          },
        ],
        { session },
      );

      await applyRatingCreated(call.doctorId as Types.ObjectId, input.stars, session);

      return {
        id: String(created._id),
        callId: String(created.callId),
        doctorId: String(created.doctorId),
        stars: created.stars,
        comment: created.comment,
        isAnonymous: created.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS,
        createdAt: created.createdAt,
      };
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        throw new AppError(httpStatus.CONFLICT, 'This call has already been rated');
      }
      throw err;
    }
  });
};

/**
 * Patient-facing list. Only when an admin has made this doctor's reviews public; otherwise an
 * empty page with meta.reviewsPublic = false (the reviews exist, they are just not shown).
 */
const listPublicForDoctor = async (doctorId: string, query: ReviewQuery) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }

  const doctor = await Doctor.findOne({
    _id: doctorId,
    approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED,
  })
    .select('_id reviewsPublic')
    .lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');

  if (doctor.reviewsPublic !== true) {
    // Private reviews: no rows, no average, no breakdown (decision 33).
    return { rows: [], meta: { ...pageMeta(query, 0), reviewsPublic: false, breakdown: null } };
  }

  const [{ rows, total }, breakdown] = await Promise.all([
    visibleReviewsOf(doctor._id as Types.ObjectId, query),
    starBreakdownOf(doctor._id as Types.ObjectId),
  ]);
  return { rows, meta: { ...pageMeta(query, total), reviewsPublic: true, breakdown } };
};

/** The doctor's own reviews (always visible to them), with the same reviewer display rules. */
const listForDoctorSelf = async (actor: Actor, query: { page: number; limit: number }) => {
  const doctor = await Doctor.findOne({ userId: actor.userId })
    .select('_id reviewsPublic ratingAvg ratingCount')
    .lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor profile not found');

  const [{ rows, total }, breakdown] = await Promise.all([
    visibleReviewsOf(doctor._id as Types.ObjectId, query),
    starBreakdownOf(doctor._id as Types.ObjectId),
  ]);
  return {
    rows,
    meta: {
      ...pageMeta(query, total),
      reviewsPublic: doctor.reviewsPublic === true,
      ratingAvg: doctor.ratingAvg,
      ratingCount: doctor.ratingCount,
      // The doctor always sees their own breakdown, public or not.
      breakdown,
    },
  };
};

/** Admin list: every rating, including private and hidden. */
const listForAdmin = async (query: { page: number; limit: number; doctorId?: string; hidden?: boolean; stars?: number }) => {
  const filter: Record<string, unknown> = {};
  if (query.doctorId) filter.doctorId = new Types.ObjectId(query.doctorId);
  if (query.hidden !== undefined) filter.hiddenAt = query.hidden ? { $ne: null } : null;
  if (query.stars !== undefined) filter.stars = query.stars;
  const [total, rows] = await Promise.all([
    Rating.countDocuments(filter),
    Rating.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);

  // Names for the page in two queries (dashboard gap 7). The admin sees the real patient name;
  // isAnonymous says the patient asked to be shown as "Patient" to the doctor and the public.
  const doctors = await Doctor.find({ _id: { $in: rows.map((r) => r.doctorId) } }).select('userId').lean();
  const users = await User.find({ _id: { $in: [...rows.map((r) => r.patientId), ...doctors.map((d) => d.userId)] } }).select('name').lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.name ?? '']));
  const doctorUser = new Map(doctors.map((d) => [String(d._id), String(d.userId)]));

  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      callId: String(r.callId),
      patientId: String(r.patientId),
      doctorId: String(r.doctorId),
      patient: { id: String(r.patientId), name: nameOf.get(String(r.patientId)) ?? '' },
      doctor: { id: String(r.doctorId), name: nameOf.get(doctorUser.get(String(r.doctorId)) ?? '') ?? '' },
      stars: r.stars,
      comment: r.comment,
      isPublic: r.isPublic,
      patientDisplay: r.patientDisplay,
      isAnonymous: r.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS,
      hiddenBy: r.hiddenBy ? String(r.hiddenBy) : null,
      hiddenReason: r.hiddenReason ?? null,
      hiddenAt: r.hiddenAt ?? null,
      createdAt: r.createdAt ?? null,
    })),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPage: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
};

/**
 * Admin hide. Idempotent if already hidden (no second aggregate decrement).
 * Only ratings that were counted (isPublic && previously visible) adjust the Doctor cache.
 */
const hide = async (actor: Actor, ratingId: string, input: { reason: string }) => {
  if (!Types.ObjectId.isValid(ratingId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid rating id');
  }

  return runInTransaction(async (session) => {
    const now = new Date();
    const claimed = await Rating.findOneAndUpdate(
      { _id: ratingId, hiddenAt: null },
      {
        $set: {
          hiddenBy: actor.userId,
          hiddenReason: input.reason,
          hiddenAt: now,
        },
      },
      { new: true, session },
    );

    if (!claimed) {
      const existing = await Rating.findById(ratingId).session(session).lean();
      if (!existing) throw new AppError(httpStatus.NOT_FOUND, 'Rating not found');
      // Already hidden — idempotent success, no aggregate change.
      return {
        id: String(existing._id),
        hidden: true,
        alreadyHidden: true,
        hiddenBy: existing.hiddenBy ? String(existing.hiddenBy) : null,
        hiddenReason: existing.hiddenReason ?? null,
        hiddenAt: existing.hiddenAt,
      };
    }

    // Only public, previously visible ratings were in the aggregate.
    if (claimed.isPublic) {
      await applyRatingHidden(claimed.doctorId as Types.ObjectId, claimed.stars, session);
    }

    return {
      id: String(claimed._id),
      hidden: true,
      alreadyHidden: false,
      hiddenBy: claimed.hiddenBy ? String(claimed.hiddenBy) : null,
      hiddenReason: claimed.hiddenReason ?? null,
      hiddenAt: claimed.hiddenAt,
    };
  });
};

export const ratingService = { create, listPublicForDoctor, listForDoctorSelf, listForAdmin, hide };
