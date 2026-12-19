// Doctor-side recovery: what a doctor owes back after a refund reversed money they had
// already received, how it is taken from later withdrawals, and how an admin writes off
// what can never be recovered. Every change is an append-only DoctorLedgerAdjustment; the
// totals on the DoctorEarning row are derived from, and always match, those entries.
import httpStatus from 'http-status';
import { ClientSession, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { DoctorEarning } from './doctorEarning.model';
import { DOCTOR_EARNING_STATUS } from './doctorEarning.constants';
import { TDoctorEarning } from './doctorEarning.interface';
import {
  DOCTOR_ADJUSTMENT_TYPE,
  DoctorLedgerAdjustment,
} from '../doctorLedgerAdjustment/doctorLedgerAdjustment.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { Doctor } from '../doctor/doctor.model';
import { User } from '../user/user.model';
import { RECOVERY_PERIOD_DEFAULT_DAYS } from '../platformSetting/platformSetting.constants';

type Id = string | Types.ObjectId;

export const outstandingOf = (e: Pick<TDoctorEarning, 'recoveryPaise' | 'recoveredPaise' | 'writtenOffPaise'>) =>
  Math.max(0, e.recoveryPaise - e.recoveredPaise - e.writtenOffPaise);

const openRecoveries = (doctorId: Id, session?: ClientSession) =>
  DoctorEarning.find({ doctorId, recoveryPaise: { $gt: 0 } })
    .sort({ reversedAt: 1, _id: 1 })
    .session(session ?? null);

/** Total the doctor still owes, across every reversed earning. */
const outstandingForDoctor = async (doctorId: Id, session?: ClientSession): Promise<number> => {
  const rows = await openRecoveries(doctorId, session);
  return rows.reduce((sum, r) => sum + outstandingOf(r), 0);
};

/**
 * What the doctor can withdraw now: released, unclaimed net earnings, minus what they
 * owe. Never negative; a debt larger than their balance carries over to the next earnings.
 * Phase 7's withdrawal request uses this figure (and the minimum withdrawal applies to it).
 */
const getWithdrawable = async (doctorId: Id, session?: ClientSession) => {
  const released = await DoctorEarning.find({
    doctorId,
    status: DOCTOR_EARNING_STATUS.RELEASED,
    withdrawalRequestId: null,
  })
    .select('netPaise')
    .session(session ?? null)
    .lean();
  const releasedUnclaimedPaise = released.reduce((s, r) => s + r.netPaise, 0);
  const outstandingRecoveryPaise = await outstandingForDoctor(doctorId, session);
  return {
    releasedUnclaimedPaise,
    outstandingRecoveryPaise,
    withdrawablePaise: Math.max(0, releasedUnclaimedPaise - outstandingRecoveryPaise),
  };
};

/**
 * Take recovery out of a withdrawal, INSIDE the withdrawal request's transaction. Oldest debt
 * first, never more than `maxPaise`. Returns how much was taken: the request must claim that
 * much extra released earnings so the doctor's payout is amount, not amount minus recovery.
 */
const applyToWithdrawal = async (
  session: ClientSession,
  input: { doctorId: Id; withdrawalRequestId: Id; maxPaise: number },
): Promise<number> => {
  let remaining = input.maxPaise;
  let applied = 0;
  for (const e of await openRecoveries(input.doctorId, session)) {
    if (remaining <= 0) break;
    const take = Math.min(outstandingOf(e), remaining);
    if (take <= 0) continue;
    const res = await DoctorEarning.updateOne(
      { _id: e._id, recoveredPaise: e.recoveredPaise, writtenOffPaise: e.writtenOffPaise },
      { $inc: { recoveredPaise: take } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Recovery changed while it was being applied');
    await DoctorLedgerAdjustment.create(
      [
        {
          doctorId: e.doctorId,
          earningId: e._id,
          callId: e.callId,
          type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_SETTLED,
          amountPaise: take,
          withdrawalRequestId: input.withdrawalRequestId,
          idempotencyKey: `earning:${e._id}:settle:${input.withdrawalRequestId}`,
          note: 'Recovered from a withdrawal',
        },
      ],
      { session },
    );
    remaining -= take;
    applied += take;
  }
  return applied;
};

/**
 * A withdrawal was REJECTED: the doctor was not paid, so the debt that request had settled is owed
 * again. Done inside the decision's transaction; each reinstatement is an append-only
 * `recovery_reopened` adjustment pointing at the same request.
 */
const reopenForRejectedWithdrawal = async (session: ClientSession, withdrawalRequestId: Id): Promise<number> => {
  const settled = await DoctorLedgerAdjustment.find({
    withdrawalRequestId,
    type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_SETTLED,
  })
    .session(session)
    .lean();
  let reopened = 0;
  for (const s of settled) {
    const res = await DoctorEarning.updateOne(
      { _id: s.earningId, recoveredPaise: { $gte: s.amountPaise } },
      { $inc: { recoveredPaise: -s.amountPaise } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Recovery changed while a rejection was recorded');
    await DoctorLedgerAdjustment.create(
      [
        {
          doctorId: s.doctorId,
          earningId: s.earningId,
          callId: s.callId,
          type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_REOPENED,
          amountPaise: s.amountPaise,
          withdrawalRequestId,
          idempotencyKey: `earning:${s.earningId}:reopen:${withdrawalRequestId}`,
          note: 'Withdrawal rejected: the debt it had settled is owed again',
        },
      ],
      { session },
    );
    reopened += s.amountPaise;
  }
  return reopened;
};

/**
 * Admin: open recoveries (read only), oldest reversal first (dashboard gap 16). "Open" is decided
 * in the query (outstanding = recovery - recovered - written off > 0), so paging and the total
 * count only open rows: a settled row never takes a slot on a page. Each row names the doctor.
 */
const listOpen = async (query: { page: number; limit: number; doctorId?: string }) => {
  const { page, limit } = query;
  const filter: Record<string, unknown> = {
    recoveryPaise: { $gt: 0 }, // the partial index
    $expr: {
      $gt: [{ $subtract: ['$recoveryPaise', { $add: [{ $ifNull: ['$recoveredPaise', 0] }, { $ifNull: ['$writtenOffPaise', 0] }] }] }, 0],
    },
  };
  if (query.doctorId) filter.doctorId = new Types.ObjectId(query.doctorId);

  const [total, rows] = await Promise.all([
    DoctorEarning.countDocuments(filter),
    DoctorEarning.find(filter)
      .sort({ reversedAt: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  const doctors = await Doctor.find({ _id: { $in: rows.map((r) => r.doctorId) } }).select('userId').lean();
  const users = await User.find({ _id: { $in: doctors.map((d) => d.userId) } }).select('name email').lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const doctorById = new Map(doctors.map((d) => [String(d._id), d]));

  return {
    rows: rows.map((r) => {
      const d = doctorById.get(String(r.doctorId));
      const u = d ? userById.get(String(d.userId)) : undefined;
      return {
        ...r,
        outstandingPaise: outstandingOf(r),
        doctor: d ? { id: String(d._id), userId: String(d.userId), name: u?.name ?? '', email: u?.email ?? null } : null,
      };
    }),
    meta: { page, limit, total, totalPage: Math.max(1, Math.ceil(total / limit)) },
  };
};

export type WaivedFilter = 'clawable' | 'clawed_back' | 'all';

/**
 * Admin: earnings whose refund came after the recovery period and was absorbed by the platform
 * (clawbackWaivedAt, decision 32): the candidates for POST /admin/recoveries/:earningId/clawback.
 * `clawable` while the earning is still released or withdrawn; once clawed back it is reversed.
 * Read only, newest waiver first.
 */
const listWaived = async (query: { status: WaivedFilter; doctorId?: string; page: number; limit: number }) => {
  const filter: Record<string, unknown> = { clawbackWaivedAt: { $type: 'date' } };
  if (query.status === 'clawable') filter.status = { $in: [DOCTOR_EARNING_STATUS.RELEASED, DOCTOR_EARNING_STATUS.WITHDRAWN] };
  if (query.status === 'clawed_back') filter.status = DOCTOR_EARNING_STATUS.REVERSED;
  if (query.doctorId) filter.doctorId = new Types.ObjectId(query.doctorId);

  const [total, rows] = await Promise.all([
    DoctorEarning.countDocuments(filter),
    DoctorEarning.find(filter)
      .sort({ clawbackWaivedAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);

  const doctors = await Doctor.find({ _id: { $in: rows.map((r) => r.doctorId) } }).select('userId').lean();
  const users = await User.find({ _id: { $in: doctors.map((d) => d.userId) } }).select('name email').lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const doctorById = new Map(doctors.map((d) => [String(d._id), d]));

  return {
    rows: rows.map((r) => {
      const d = doctorById.get(String(r.doctorId));
      const u = d ? userById.get(String(d.userId)) : undefined;
      return {
        earningId: String(r._id),
        callId: String(r.callId),
        status: r.status,
        clawable: r.status === DOCTOR_EARNING_STATUS.RELEASED || r.status === DOCTOR_EARNING_STATUS.WITHDRAWN,
        grossPaise: r.grossPaise,
        netPaise: r.netPaise,
        clawbackWaivedAt: r.clawbackWaivedAt,
        reversedAt: r.reversedAt ?? null,
        recoveryPaise: r.recoveryPaise ?? 0,
        outstandingPaise: outstandingOf(r),
        doctor: d ? { id: String(d._id), userId: String(d.userId), name: u?.name ?? '', email: u?.email ?? null } : null,
      };
    }),
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

/**
 * Admin write-off of what is still outstanding on one reversed earning. Allowed only after
 * the recovery period (PlatformSetting.recoveryPeriodDays, counted from reversedAt; default 90 days (client decision),
 * admin-editable; null disables write-offs).
 * Recorded as an append-only adjustment; the earning row and its history are untouched
 * apart from the running total.
 */
/**
 * PlatformSetting.recoveryPeriodDays, read inside the caller's session. lean() applies no schema
 * defaults, so a missing field (an older settings document, or none at all) means the default.
 * An explicit null means disabled (no write-offs, and no refund waiver: always claw back).
 */
export const recoveryPeriodDaysIn = async (session: ClientSession): Promise<number | null> => {
  const setting = await PlatformSetting.findOne().select('recoveryPeriodDays').session(session).lean();
  return setting?.recoveryPeriodDays === undefined ? RECOVERY_PERIOD_DEFAULT_DAYS : setting.recoveryPeriodDays;
};

const writeOff = async (actor: { userId: string }, input: { earningId: string; note: string }) => {
  if (!Types.ObjectId.isValid(input.earningId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid earning id');

  return runInTransaction(async (session) => {
    const days = await recoveryPeriodDaysIn(session);
    if (days === null) {
      throw new AppError(httpStatus.CONFLICT, 'Write-offs are disabled (recoveryPeriodDays is null)');
    }

    const e = await DoctorEarning.findById(input.earningId).session(session);
    if (!e) throw new AppError(httpStatus.NOT_FOUND, 'Earning not found');
    const outstanding = outstandingOf(e);
    if (e.status !== DOCTOR_EARNING_STATUS.REVERSED || outstanding <= 0) {
      throw new AppError(httpStatus.CONFLICT, 'This earning has no outstanding recovery');
    }
    const eligibleAt = new Date((e.reversedAt as Date).getTime() + days * 24 * 3600 * 1000);
    if (Date.now() < eligibleAt.getTime()) {
      throw new AppError(httpStatus.CONFLICT, `The recovery period has not ended (write-off allowed from ${eligibleAt.toISOString()})`);
    }

    const res = await DoctorEarning.updateOne(
      { _id: e._id, recoveredPaise: e.recoveredPaise, writtenOffPaise: e.writtenOffPaise },
      { $inc: { writtenOffPaise: outstanding } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Recovery changed while it was being written off');

    await DoctorLedgerAdjustment.create(
      [
        {
          doctorId: e.doctorId,
          earningId: e._id,
          callId: e.callId,
          type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_WRITE_OFF,
          amountPaise: outstanding,
          idempotencyKey: `earning:${e._id}:writeoff`,
          createdBy: actor.userId,
          note: input.note,
          metadata: { recoveryPeriodDays: days, reversedAt: e.reversedAt },
        },
      ],
      { session },
    );
    return { earningId: String(e._id), writtenOffPaise: outstanding };
  }).catch((err) => {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, 'This recovery has already been written off');
    }
    throw err;
  });
};

export const recoveryService = {
  listWaived,
  outstandingForDoctor,
  getWithdrawable,
  applyToWithdrawal,
  reopenForRejectedWithdrawal,
  listOpen,
  writeOff,
};
