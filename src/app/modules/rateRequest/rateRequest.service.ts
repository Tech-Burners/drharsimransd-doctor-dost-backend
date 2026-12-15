// Rate change requests (client decision 2026-12-15, replaces decision 3). The admin controls
// every doctor's rates, retainer and commission alike. A doctor proposes a day + night pair;
// it takes effect only when an admin approves it (as submitted, or with edited values), from
// the rate-request queue or as part of the doctor's verification. A new request replaces the
// pending one. Each call snapshots its rate at start, so an approval never changes a call in
// progress.
//
// Ownership: the doctor is resolved from the authenticated user id, never from the request.
import httpStatus from 'http-status';
import { ClientSession, PipelineStage, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { Doctor } from '../doctor/doctor.model';
import { applyRates, UpdateRatesInput } from '../doctor/doctor.service';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { RateRequest, TRateRequest } from './rateRequest.model';
import { RATE_REQUEST_DECIDED_VIA, RATE_REQUEST_STATUS, TRateRequestDecidedVia, TRateRequestStatus } from './rateRequest.constants';
import { toRateRequestView } from './rateRequest.view';

type Actor = { userId: string; role?: string };
type DoctorDoc = InstanceType<typeof Doctor>;

const pageMeta = (page: number, limit: number, total: number) => ({
  page,
  limit,
  total,
  totalPage: Math.max(1, Math.ceil(total / limit)),
});

const ownDoctor = async (actor: Actor) => {
  const doctor = await Doctor.findOne({ userId: actor.userId });
  if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor profile not found');
  return doctor;
};

/**
 * Doctor: propose rates. Supersedes the pending request, if any, then inserts the new one. Not a
 * transaction: if the insert fails after the supersede the doctor simply has no pending request
 * and submits again. Two concurrent submits: the partial unique index lets one win (409 for the
 * other). Admins are notified in-app through the outbox.
 */
const submit = async (actor: Actor, input: UpdateRatesInput, now: Date = new Date()) => {
  const doctor = await ownDoctor(actor);
  const id = new Types.ObjectId();

  const replaced = await RateRequest.findOneAndUpdate(
    { doctorId: doctor._id, status: RATE_REQUEST_STATUS.PENDING },
    { $set: { status: RATE_REQUEST_STATUS.SUPERSEDED, supersededBy: id, decidedAt: now } },
    { new: true },
  ).lean();

  let created;
  try {
    created = await RateRequest.create({
      _id: id,
      doctorId: doctor._id,
      requestedDayPaise: input.consultationRateDayPaise,
      requestedNightPaise: input.consultationRateNightPaise,
      previousDayPaise: doctor.consultationRateDayPaise ?? null,
      previousNightPaise: doctor.consultationRateNightPaise ?? null,
      status: RATE_REQUEST_STATUS.PENDING,
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, 'Another rate request was submitted at the same time. Please try again');
    }
    throw err;
  }

  const [user, admins] = await Promise.all([
    User.findById(actor.userId).select('name').lean(),
    User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE }).select('_id').lean(),
  ]);
  const view = toRateRequestView(created.toObject());
  await outboxService.addEvents(
    undefined,
    admins.map((a) => ({
      type: OUTBOX_EVENT_TYPE.RATE_REQUEST_SUBMITTED_ADMIN_NOTICE,
      dedupeKey: `rate-request:${String(id)}:submitted:${String(a._id)}`,
      payload: {
        userId: String(a._id),
        requestId: String(id),
        doctorId: String(doctor._id),
        doctorName: user?.name ?? '',
        requested: view.requested,
        previous: view.previous,
        replacedPending: replaced !== null,
      },
    })),
  );

  return { ...view, replacedRequestId: replaced ? String(replaced._id) : null };
};

/** Doctor: own request history, newest first. */
const listOwn = async (actor: Actor, q: { page: number; limit: number }) => {
  const doctor = await ownDoctor(actor);
  const filter = { doctorId: doctor._id };
  const [total, rows] = await Promise.all([
    RateRequest.countDocuments(filter),
    RateRequest.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
  ]);
  return { rows: rows.map(toRateRequestView), meta: pageMeta(q.page, q.limit, total) };
};

export type AdminRateRequestListInput = {
  status?: TRateRequestStatus;
  doctorId?: string;
  page: number;
  limit: number;
};

/** Admin: all requests, pending first then newest; filter by status and doctor. */
const adminList = async (q: AdminRateRequestListInput) => {
  const match: Record<string, unknown> = {};
  if (q.status) match.status = q.status;
  if (q.doctorId) match.doctorId = new Types.ObjectId(q.doctorId);

  const pipeline: PipelineStage[] = [
    { $match: match },
    { $addFields: { _rank: { $cond: [{ $eq: ['$status', RATE_REQUEST_STATUS.PENDING] }, 0, 1] } } },
    {
      $facet: {
        rows: [
          { $sort: { _rank: 1, createdAt: -1, _id: -1 } },
          { $skip: (q.page - 1) * q.limit },
          { $limit: q.limit },
          { $lookup: { from: Doctor.collection.name, localField: 'doctorId', foreignField: '_id', as: '_doctor' } },
          { $unwind: { path: '$_doctor', preserveNullAndEmptyArrays: true } },
          { $lookup: { from: User.collection.name, localField: '_doctor.userId', foreignField: '_id', as: '_user' } },
          { $unwind: { path: '$_user', preserveNullAndEmptyArrays: true } },
        ],
        total: [{ $count: 'n' }],
      },
    },
  ];
  const [out] = await RateRequest.aggregate<{
    rows: Array<TRateRequest & {
      _id: Types.ObjectId;
      _doctor?: {
        _id: Types.ObjectId; payoutMode?: string; approvalStatus?: string;
        consultationRateDayPaise?: number | null; consultationRateNightPaise?: number | null;
      };
      _user?: { name?: string; email?: string; profileImage?: string };
    }>;
    total: { n: number }[];
  }>(pipeline);

  const rows = (out?.rows ?? []).map((r) => ({
    ...toRateRequestView(r),
    decidedBy: r.decidedBy ? String(r.decidedBy) : null,
    doctor: r._doctor
      ? {
          id: String(r._doctor._id),
          name: r._user?.name ?? '',
          email: r._user?.email ?? '',
          profileImage: r._user?.profileImage ?? '',
          payoutMode: r._doctor.payoutMode ?? null,
          approvalStatus: r._doctor.approvalStatus ?? null,
          currentRates:
            r._doctor.consultationRateDayPaise == null || r._doctor.consultationRateNightPaise == null
              ? null
              : {
                  consultationRateDayPaise: r._doctor.consultationRateDayPaise,
                  consultationRateNightPaise: r._doctor.consultationRateNightPaise,
                },
        }
      : null,
  }));
  return { rows, meta: pageMeta(q.page, q.limit, out?.total[0]?.n ?? 0) };
};

/** The doctor's pending request, read inside the caller's session. */
const findPendingInSession = (doctorId: Types.ObjectId, session: ClientSession) =>
  RateRequest.findOne({ doctorId, status: RATE_REQUEST_STATUS.PENDING }).session(session).lean();

/**
 * Approve inside the caller's transaction: claim the pending request, write the rates to the
 * doctor with SettingChangeLog (changedBy = admin), and queue the doctor's in-app notice. Shared
 * by the rate-request queue and the verification decision, so both approve the same way.
 */
const approveInSession = async (
  session: ClientSession,
  args: {
    requestId: Types.ObjectId | string;
    doctor: DoctorDoc;
    adminId: string;
    edited?: UpdateRatesInput;
    via: TRateRequestDecidedVia;
    now: Date;
  },
) => {
  const pending = await RateRequest.findOne({ _id: args.requestId, status: RATE_REQUEST_STATUS.PENDING })
    .session(session)
    .lean();
  if (!pending) throw new AppError(httpStatus.CONFLICT, 'This rate request has already been decided');

  const rates: UpdateRatesInput = args.edited ?? {
    consultationRateDayPaise: pending.requestedDayPaise,
    consultationRateNightPaise: pending.requestedNightPaise,
  };
  const decided = await RateRequest.findOneAndUpdate(
    { _id: pending._id, status: RATE_REQUEST_STATUS.PENDING },
    {
      $set: {
        status: RATE_REQUEST_STATUS.APPROVED,
        approvedDayPaise: rates.consultationRateDayPaise,
        approvedNightPaise: rates.consultationRateNightPaise,
        decidedVia: args.via,
        decidedBy: new Types.ObjectId(args.adminId),
        decidedAt: args.now,
      },
    },
    { new: true, session },
  ).lean();
  if (!decided) throw new AppError(httpStatus.CONFLICT, 'This rate request has already been decided');

  const applied = await applyRates(args.doctor, rates, new Types.ObjectId(args.adminId), session);
  const view = toRateRequestView(decided);
  await outboxService.addEvents(session, [
    {
      type: OUTBOX_EVENT_TYPE.RATE_REQUEST_DECIDED_DOCTOR_NOTICE,
      dedupeKey: `rate-request:${String(decided._id)}:decided`,
      payload: {
        userId: String(args.doctor.userId),
        requestId: String(decided._id),
        status: RATE_REQUEST_STATUS.APPROVED,
        requested: view.requested,
        approved: view.approved,
        edited: view.edited,
        reason: null,
      },
    },
  ]);
  return { request: view, applied };
};

const loadPendingForDecision = async (requestId: string, session: ClientSession) => {
  if (!Types.ObjectId.isValid(requestId)) throw new AppError(httpStatus.NOT_FOUND, 'Rate request not found');
  const row = await RateRequest.findById(requestId).session(session).lean();
  if (!row) throw new AppError(httpStatus.NOT_FOUND, 'Rate request not found');
  if (row.status !== RATE_REQUEST_STATUS.PENDING) {
    throw new AppError(httpStatus.CONFLICT, `This rate request is already ${row.status}`);
  }
  return row;
};

/** Admin: approve as submitted, or with edited values. One transaction. */
const approve = async (actor: Actor, requestId: string, edited?: UpdateRatesInput) =>
  runInTransaction(async (session) => {
    const row = await loadPendingForDecision(requestId, session);
    const doctor = await Doctor.findById(row.doctorId).session(session);
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    const out = await approveInSession(session, {
      requestId: row._id,
      doctor,
      adminId: actor.userId,
      edited,
      via: RATE_REQUEST_DECIDED_VIA.RATE_REQUEST,
      now: new Date(),
    });
    return { ...out.request, doctorId: String(doctor._id), rateUpdatedAt: out.applied.rateUpdatedAt };
  });

/** Admin: reject with a reason. The doctor's current rates stay. One transaction with the notice. */
const reject = async (actor: Actor, requestId: string, reason: string) =>
  runInTransaction(async (session) => {
    const row = await loadPendingForDecision(requestId, session);
    const doctor = await Doctor.findById(row.doctorId).select('userId').session(session).lean();
    if (!doctor) throw new AppError(httpStatus.NOT_FOUND, 'Doctor not found');
    const decided = await RateRequest.findOneAndUpdate(
      { _id: row._id, status: RATE_REQUEST_STATUS.PENDING },
      {
        $set: {
          status: RATE_REQUEST_STATUS.REJECTED,
          rejectionReason: reason,
          decidedVia: RATE_REQUEST_DECIDED_VIA.RATE_REQUEST,
          decidedBy: new Types.ObjectId(actor.userId),
          decidedAt: new Date(),
        },
      },
      { new: true, session },
    ).lean();
    if (!decided) throw new AppError(httpStatus.CONFLICT, 'This rate request has already been decided');
    const view = toRateRequestView(decided);
    await outboxService.addEvents(session, [
      {
        type: OUTBOX_EVENT_TYPE.RATE_REQUEST_DECIDED_DOCTOR_NOTICE,
        dedupeKey: `rate-request:${String(decided._id)}:decided`,
        payload: {
          userId: String(doctor.userId),
          requestId: String(decided._id),
          status: RATE_REQUEST_STATUS.REJECTED,
          requested: view.requested,
          approved: null,
          edited: false,
          reason,
        },
      },
    ]);
    return { ...view, doctorId: String(doctor._id) };
  });

export const rateRequestService = {
  submit,
  listOwn,
  adminList,
  approve,
  reject,
  findPendingInSession,
  approveInSession,
};
