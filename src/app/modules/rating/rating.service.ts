// Ratings (Phase 8). Aggregates live on Doctor.ratingAvg / ratingCount — never scan Ratings on list.
// Q5 (comments public / reviewer naming / who may hide) remains UNCONFIRMED: schema defaults apply
// (isPublic=true, patientDisplay=name); hide is admin-only.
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
import { RATING_PATIENT_DISPLAY } from './rating.constants';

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

const toPublicRating = (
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
  patientDisplay: row.patientDisplay,
  // Q5 unconfirmed: default display is name; show name only for that mode.
  patientName:
    row.patientDisplay === RATING_PATIENT_DISPLAY.ANONYMOUS
      ? null
      : row.patientDisplay === RATING_PATIENT_DISPLAY.INITIALS
        ? initialsOf(patientName)
        : patientName,
  createdAt: row.createdAt ?? null,
});

const initialsOf = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  return parts.map((p) => p[0]!.toUpperCase()).join('.');
};

/**
 * Patient rates their own completed, non-free call. Once per call (unique callId).
 * Defaults: isPublic=true, patientDisplay=name (Q5 unconfirmed — not client-selectable).
 */
const create = async (
  actor: Actor,
  callId: string,
  input: { stars: number; comment?: string },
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
            // Explicit defaults — do not accept overrides from the client.
            isPublic: true,
            patientDisplay: RATING_PATIENT_DISPLAY.NAME,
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

/** Public list: isPublic && not hidden. Does not touch Doctor aggregates. */
const listPublicForDoctor = async (
  doctorId: string,
  query: { page: number; limit: number },
) => {
  if (!Types.ObjectId.isValid(doctorId)) {
    throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
  }

  const doctor = await Doctor.findOne({
    _id: doctorId,
    approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED,
  })
    .select('_id')
    .lean();
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');

  const filter = {
    doctorId: doctor._id,
    isPublic: true,
    hiddenAt: null,
  };

  const [total, rows] = await Promise.all([
    Rating.countDocuments(filter),
    Rating.find(filter)
      .sort({ createdAt: -1, _id: -1 })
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
    rows: rows.map((r) => toPublicRating(r, nameById.get(String(r.patientId)) ?? '')),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPage: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
};

/** Admin list: every rating, including private and hidden. */
const listForAdmin = async (query: { page: number; limit: number }) => {
  const [total, rows] = await Promise.all([
    Rating.countDocuments({}),
    Rating.find({})
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);

  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      callId: String(r.callId),
      patientId: String(r.patientId),
      doctorId: String(r.doctorId),
      stars: r.stars,
      comment: r.comment,
      isPublic: r.isPublic,
      patientDisplay: r.patientDisplay,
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

export const ratingService = { create, listPublicForDoctor, listForAdmin, hide };
