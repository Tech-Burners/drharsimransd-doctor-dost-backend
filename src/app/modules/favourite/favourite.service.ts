// Favourite doctors (decision 50). The patient is always the token subject. A doctor can be
// added only while patients can see them (approved, not suspended or deleted); the list shows
// only those, in the public card shape, so suspension and review visibility apply as they do
// in GET /doctors. Single-document writes, no transaction.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { Doctor } from '../doctor/doctor.model';
import { DOCTOR_APPROVAL_STATUS } from '../doctor/doctor.constants';
import { consultationsCountOf, toPublicDoctorView } from '../doctor/doctor.service';
import { PatientFavourite } from './favourite.model';

type Actor = { userId: string; role: string };

const NOT_FOUND = 'Doctor not found';

const add = async (actor: Actor, doctorId: string) => {
  const visible = await Doctor.exists({ _id: doctorId, approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED });
  if (!visible) throw new AppError(httpStatus.NOT_FOUND, NOT_FOUND);
  const res = await PatientFavourite.updateOne(
    { patientId: new Types.ObjectId(actor.userId), doctorId: new Types.ObjectId(doctorId) },
    { $setOnInsert: { patientId: new Types.ObjectId(actor.userId), doctorId: new Types.ObjectId(doctorId) } },
    { upsert: true },
  ).catch((err) => {
    // Two adds racing: the other one inserted it, which is the same outcome.
    if ((err as { code?: number }).code === 11000) return { upsertedCount: 0 };
    throw err;
  });
  return { doctorId, isFavourite: true, added: res.upsertedCount === 1 };
};

/** Idempotent. Works whatever the doctor's state, so a suspended doctor can be removed too. */
const remove = async (actor: Actor, doctorId: string) => {
  const res = await PatientFavourite.deleteOne({
    patientId: new Types.ObjectId(actor.userId),
    doctorId: new Types.ObjectId(doctorId),
  });
  return { doctorId, isFavourite: false, removed: res.deletedCount === 1 };
};

const list = async (actor: Actor, input: { page: number; limit: number }) => {
  const { page, limit } = input;
  const [agg] = await PatientFavourite.aggregate<{
    total: Array<{ n: number }>;
    rows: Array<{ doctorId: Types.ObjectId }>;
  }>([
    { $match: { patientId: new Types.ObjectId(actor.userId) } },
    {
      $lookup: {
        from: Doctor.collection.name,
        localField: 'doctorId',
        foreignField: '_id',
        as: 'doctor',
        pipeline: [
          { $match: { approvalStatus: DOCTOR_APPROVAL_STATUS.APPROVED, isDeleted: { $ne: true } } },
          { $project: { _id: 1 } },
        ],
      },
    },
    { $match: { 'doctor.0': { $exists: true } } },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $facet: {
        total: [{ $count: 'n' }],
        rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { doctorId: 1 } }],
      },
    },
  ]);
  const total = agg?.total[0]?.n ?? 0;
  const ids = (agg?.rows ?? []).map((r) => r.doctorId);
  const docs = await Doctor.find({ _id: { $in: ids } }).populate('userId', 'name profileImage').lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const consultations = await consultationsCountOf(ids);
  const rows = ids
    .map((id) => byId.get(String(id)))
    .filter((d) => d !== undefined)
    .map((d) => toPublicDoctorView(d as InstanceType<typeof Doctor>, new Set([String(d!._id)]), consultations));
  return { rows, meta: { page, limit, total, totalPage: Math.max(1, Math.ceil(total / limit)) } };
};

export const favouriteService = { add, remove, list };
