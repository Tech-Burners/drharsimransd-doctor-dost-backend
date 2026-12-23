// Doctor earnings and withdrawals (Phase 7).
//
//   earnings   GET  /doctor/earnings            held / released / forfeited ... and what is withdrawable
//   mine       GET  /doctor/withdrawals         the doctor's own requests, newest first, masked destination
//   request    POST /doctor/withdrawals         ONE session: the request, the recovery it settles, and the
//                                               claim stamped on the funding earnings
//   list       GET  /admin/withdrawals          the admin's queue (read only)
//   decide     POST /admin/withdrawals/:id/decide  paid with a reference, or rejected with a reason
//
// withdrawable = released, unclaimed net earnings, MINUS what the doctor still owes after refunds
// (client decision 25/26). The claim `{ withdrawalRequestId: null }` filter is the lock: without it two
// concurrent requests could both fund themselves from the same earnings.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import { Call } from '../call/call.model';
import { runInTransaction } from '../../../shared/transaction';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { DOCTOR_EARNING_STATUS as ES } from '../doctorEarning/doctorEarning.constants';
import { recoveryService } from '../doctorEarning/recovery.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { WithdrawalRequest } from './withdrawalRequest.model';
import { WITHDRAWAL_DESTINATION_TYPE, WITHDRAWAL_REQUEST_STATUS as WS } from './withdrawalRequest.constants';
import { WithdrawalDecisionInput, WithdrawalRequestInput } from './withdrawal.validation';
import { User } from '../user/user.model';
import { DoctorLedgerAdjustment, DOCTOR_ADJUSTMENT_TYPE } from '../doctorLedgerAdjustment/doctorLedgerAdjustment.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';

type Actor = { userId: string; role?: string };

const mask = (v: string | null | undefined) => (v ? `${'*'.repeat(Math.max(v.length - 4, 0))}${v.slice(-4)}` : '');

/** What the doctor sees of a destination: never the full account number. */
const publicDestination = (snap: Record<string, unknown> | undefined) => {
  if (!snap) return null;
  return snap.type === 'bank'
    ? { type: 'bank', accountName: snap.accountName, accountNumber: mask(snap.accountNumber as string), bankName: snap.bankName, ifsc: snap.ifsc }
    : { type: 'upi', upiId: snap.upiId };
};

/** A withdrawal as its doctor sees it (masked destination). */
const publicWithdrawal = (w: {
  _id: unknown; amountPaise: number; status: string; destinationSnapshot?: unknown;
  referenceNo?: string | null; rejectionReason?: string | null; requestedAt: Date; decidedAt?: Date | null;
}) => ({
  id: String(w._id),
  amountPaise: w.amountPaise,
  status: w.status,
  destination: publicDestination(w.destinationSnapshot as Record<string, unknown>),
  referenceNo: w.referenceNo ?? null,
  rejectionReason: w.rejectionReason ?? null,
  requestedAt: w.requestedAt,
  decidedAt: w.decidedAt ?? null,
});

const doctorOf = async (actor: Actor) => {
  const doctor = await Doctor.findOne({ userId: actor.userId });
  if (!doctor) throw new AppError(httpStatus.FORBIDDEN, 'Only a doctor has earnings');
  return doctor;
};

// ----------------------------------------------------------------- earnings

const earnings = async (actor: Actor, query: { status?: string; page: number; limit: number }) => {
  const doctor = await doctorOf(actor);
  const doctorId = doctor._id;
  const filter = { doctorId, ...(query.status ? { status: query.status } : {}) };

  const [byStatus, claimed, total, rows, recent, wd, settings] = await Promise.all([
    DoctorEarning.aggregate([{ $match: { doctorId } }, { $group: { _id: '$status', netPaise: { $sum: '$netPaise' }, count: { $sum: 1 } } }]),
    // released money already claimed by a pending request: neither available nor paid yet
    DoctorEarning.aggregate([
      { $match: { doctorId, status: ES.RELEASED, withdrawalRequestId: { $ne: null } } },
      { $group: { _id: null, netPaise: { $sum: '$netPaise' } } },
    ]),
    DoctorEarning.countDocuments(filter),
    DoctorEarning.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select('callId grossPaise commissionPaise netPaise status heldAt releasedAt forfeitedAt reversedAt withdrawalRequestId recoveryPaise recoveredPaise writtenOffPaise createdAt')
      .lean(),
    WithdrawalRequest.find({ doctorId }).sort({ requestedAt: -1 }).limit(10).lean(),
    recoveryService.getWithdrawable(doctorId),
    PlatformSetting.findOne(),
  ]);

  // The patient's name, exactly as the doctor's call history gives it (call.view.ts: User.name, '' if unknown).
  const calls = await Call.find({ _id: { $in: rows.map((r) => r.callId) } }).select('patientId').lean();
  const patients = await User.find({ _id: { $in: calls.map((c) => c.patientId) } }).select('name').lean();
  const nameOfUser = new Map(patients.map((u) => [String(u._id), u.name ?? '']));
  const patientOfCall = new Map(calls.map((c) => [String(c._id), nameOfUser.get(String(c.patientId)) ?? '']));

  const sum = (s: string) => byStatus.find((x) => x._id === s)?.netPaise ?? 0;
  return {
    summary: {
      heldPaise: sum(ES.HELD),
      releasedPaise: sum(ES.RELEASED),
      forfeitedPaise: sum(ES.FORFEITED),
      reversedPaise: sum(ES.REVERSED),
      withdrawnPaise: sum(ES.WITHDRAWN),
      claimedByPendingRequestPaise: claimed[0]?.netPaise ?? 0,
      // released, unclaimed: what the plan calls "withdrawable" before any debt is netted
      releasedUnclaimedPaise: wd.releasedUnclaimedPaise,
      outstandingRecoveryPaise: wd.outstandingRecoveryPaise,
      // the figure a withdrawal may use; never negative
      withdrawablePaise: wd.withdrawablePaise,
      minWithdrawalPaise: settings?.minWithdrawalPaise ?? null,
      isRetainer: doctor.payoutMode === 'retainer',
    },
    earnings: rows.map((r) => ({ ...r, patientName: patientOfCall.get(String(r.callId)) ?? '' })),
    recentWithdrawals: recent.map(publicWithdrawal),
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

// --------------------------------------------------------------------- mine

/** GET /doctor/withdrawals: the token's doctor only, newest first, paged like /doctor/earnings. */
const mine = async (actor: Actor, query: { status?: string; page: number; limit: number }) => {
  const doctor = await doctorOf(actor);
  const filter = { doctorId: doctor._id, ...(query.status ? { status: query.status } : {}) };
  const [total, rows] = await Promise.all([
    WithdrawalRequest.countDocuments(filter),
    WithdrawalRequest.find(filter)
      .sort({ requestedAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
  ]);
  return {
    rows: rows.map(publicWithdrawal),
    meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) },
  };
};

// ------------------------------------------------------------------ request

interface DoctorPayoutFields {
  preferredPayout?: string | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  bankName?: string | null;
  bankIfsc?: string | null;
  upiId?: string | null;
}

/** The payout destination, taken from the doctor's OWN profile (bank or UPI, the doctor's choice). */
const destinationFor = (doctor: DoctorPayoutFields, wanted?: string): Record<string, unknown> => {
  const type = wanted ?? doctor.preferredPayout;
  if (type === WITHDRAWAL_DESTINATION_TYPE.BANK) {
    if (!doctor.bankAccountName || !doctor.bankAccountNumber || !doctor.bankIfsc) {
      throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Add your bank account name, number and IFSC to your profile first', '', 'destinationType', ERROR_CODE.PAYOUT_DETAILS_MISSING);
    }
    return { type: 'bank', accountName: doctor.bankAccountName, accountNumber: doctor.bankAccountNumber, bankName: doctor.bankName ?? '', ifsc: doctor.bankIfsc };
  }
  if (type === WITHDRAWAL_DESTINATION_TYPE.UPI) {
    if (!doctor.upiId) throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Add your UPI id to your profile first', '', 'destinationType', ERROR_CODE.PAYOUT_DETAILS_MISSING);
    return { type: 'upi', upiId: doctor.upiId };
  }
  throw new AppError(httpStatus.UNPROCESSABLE_ENTITY, 'Choose bank transfer or UPI and add the details to your profile first', '', 'destinationType', ERROR_CODE.PAYOUT_DETAILS_MISSING);
};

/**
 * After the request commits, every active admin gets an in-app notice (dashboard gap 8). Outside the
 * session, like the rate request notice: the request is the record, the pending count is the fallback.
 */
/** The Idempotency-Key of this request and the hash of its body (requireIdempotency). */
type IdemRef = { key: string; requestHash: string };

const isKeyClash = (err: unknown) => {
  const e = err as { code?: number; keyPattern?: Record<string, unknown>; message?: string };
  return e?.code === 11000 && (Boolean(e.keyPattern?.idempotencyKey) || String(e.message ?? '').includes('doctor_idempotency_key'));
};

/**
 * The 201 body for a request already made under this key, with its CURRENT status. null when the
 * doctor has no request under the key; 'mismatch' when it was made with a different body.
 * requestedPaise is the retried body's amount: the same hash means the same body.
 */
const replayByKey = async (actor: Actor, idem: IdemRef, requestedPaise: number) => {
  const doctor = await Doctor.findOne({ userId: actor.userId }).select('_id').lean();
  if (!doctor) return null;
  const w = await WithdrawalRequest.findOne({ doctorId: doctor._id, idempotencyKey: idem.key }).lean();
  if (!w) return null;
  if (w.requestHash !== idem.requestHash) return 'mismatch' as const;
  const [earningsClaimed, settled] = await Promise.all([
    DoctorEarning.countDocuments({ withdrawalRequestId: w._id }),
    DoctorLedgerAdjustment.aggregate([
      { $match: { withdrawalRequestId: w._id, type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_SETTLED } },
      { $group: { _id: null, paise: { $sum: '$amountPaise' } } },
    ]),
  ]);
  return {
    created: true as const,
    withdrawalId: String(w._id),
    requestedPaise,
    amountPaise: w.amountPaise,
    recoverySettledPaise: (settled[0]?.paise as number | undefined) ?? 0,
    earningsClaimed,
    status: w.status,
    destination: publicDestination(w.destinationSnapshot as Record<string, unknown>),
  };
};

const request = async (actor: Actor, input: WithdrawalRequestInput, idem?: IdemRef) => {
  let result: Awaited<ReturnType<typeof requestInSession>>;
  try {
    result = await requestInSession(actor, input, idem);
  } catch (err) {
    // Another run of the same key committed first (a stale key taken over while the first run
    // was still alive). The transaction was aborted, so nothing of this run was written,
    // claimed earnings included: answer with the request that exists.
    if (idem && isKeyClash(err)) {
      const existing = await replayByKey(actor, idem, input.amountPaise);
      if (existing === 'mismatch') {
        throw new AppError(httpStatus.CONFLICT, 'Idempotency-Key was already used with a different request', '', undefined, ERROR_CODE.IDEMPOTENCY_KEY_REUSED);
      }
      if (existing) return existing;
    }
    throw err;
  }
  if (result.created) {
    const [doctor, user, admins] = await Promise.all([
      Doctor.findOne({ userId: actor.userId }).select('_id').lean(),
      User.findById(actor.userId).select('name').lean(),
      User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE }).select('_id').lean(),
    ]);
    await outboxService.addEvents(
      undefined,
      admins.map((a) => ({
        type: OUTBOX_EVENT_TYPE.WITHDRAWAL_REQUESTED_ADMIN_NOTICE,
        dedupeKey: `withdrawal:${result.withdrawalId}:requested:${String(a._id)}`,
        payload: {
          userId: String(a._id),
          withdrawalId: result.withdrawalId,
          doctorId: doctor ? String(doctor._id) : null,
          doctorName: user?.name ?? '',
          amountPaise: result.amountPaise,
          method: result.destination?.type ?? null,
        },
      })),
    );
  }
  return result;
};

const requestInSession = async (actor: Actor, input: WithdrawalRequestInput, idem?: IdemRef) =>
  runInTransaction(async (session) => {
    const doctor = await Doctor.findOne({ userId: actor.userId }).session(session);
    if (!doctor) throw new AppError(httpStatus.FORBIDDEN, 'Only a doctor can withdraw');

    // Earnings follow the call's payout mode snapshot, not the doctor's current mode. A call made
    // in retainer mode creates no earning row (call.service finalize), so every DoctorEarning row
    // came from a commission-mode call and stays the doctor's to withdraw after a switch to
    // retainer: a switch never strands settled money. A retainer doctor with none of it
    // (the normal case) gets a message, not an error.
    if (doctor.payoutMode === 'retainer') {
      const available = await recoveryService.getWithdrawable(doctor._id, session);
      if (available.withdrawablePaise === 0) {
        return {
          created: false as const,
          reason: 'retainer',
          message: 'You are on a retainer and have no earnings from commission calls to withdraw.',
        };
      }
    }

    const settings = await PlatformSetting.findOne().session(session);
    if (!settings) throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Withdrawals are not configured');
    const destination = destinationFor(doctor, input.destinationType);

    // Recomputed SERVER-SIDE, inside the session; the app's view of the balance is never trusted.
    const wd = await recoveryService.getWithdrawable(doctor._id, session);
    if (input.amountPaise < settings.minWithdrawalPaise) {
      throw new AppError(httpStatus.BAD_REQUEST, `The minimum withdrawal is ${settings.minWithdrawalPaise} paise`, '', 'amountPaise', ERROR_CODE.BELOW_MINIMUM);
    }
    if (input.amountPaise > wd.withdrawablePaise) {
      throw new AppError(httpStatus.BAD_REQUEST, 'The amount is more than your available balance', '', 'amountPaise', ERROR_CODE.INSUFFICIENT_BALANCE);
    }

    // The debt from refunded calls is settled by this request: the claim funds payout PLUS that recovery.
    const requestId = new Types.ObjectId();
    const applied = await recoveryService.applyToWithdrawal(session, {
      doctorId: doctor._id,
      withdrawalRequestId: requestId,
      maxPaise: wd.outstandingRecoveryPaise,
    });
    if (applied !== wd.outstandingRecoveryPaise) {
      throw new AppError(httpStatus.CONFLICT, 'Your balance changed. Please try again.', '', '', ERROR_CODE.BALANCE_CHANGED);
    }
    const funding = input.amountPaise + applied;

    // Oldest released, unclaimed earnings first, whole rows, until the funding is covered.
    const rows = await DoctorEarning.find({ doctorId: doctor._id, status: ES.RELEASED, withdrawalRequestId: null })
      .sort({ releasedAt: 1, _id: 1 })
      .select('netPaise')
      .session(session);
    const chosen: typeof rows = [];
    let covered = 0;
    for (const r of rows) {
      if (covered >= funding) break;
      chosen.push(r);
      covered += r.netPaise;
    }
    if (covered < funding) throw new AppError(httpStatus.BAD_REQUEST, 'The amount is more than your available balance', '', 'amountPaise', ERROR_CODE.INSUFFICIENT_BALANCE);

    // Earnings are claimed whole, so the payout is the claimed total less the debt settled. That can be a
    // little MORE than asked (by less than one earning); it is the doctor's own released money.
    const payoutPaise = covered - applied;

    const [created] = await WithdrawalRequest.create(
      [
        {
          _id: requestId,
          doctorId: doctor._id,
          amountPaise: payoutPaise,
          destinationType: destination.type,
          destinationSnapshot: destination,
          status: WS.PENDING,
          requestedAt: new Date(),
          ...(idem && { idempotencyKey: idem.key, requestHash: idem.requestHash }),
        },
      ],
      { session },
    );

    // THE LOCK: only unclaimed, still-released rows. If any row was taken meanwhile the count is short
    // and the whole transaction aborts.
    let stamped = 0;
    for (const r of chosen) {
      const res = await DoctorEarning.updateOne(
        { _id: r._id, status: ES.RELEASED, withdrawalRequestId: null },
        { $set: { withdrawalRequestId: requestId } },
        { session },
      );
      stamped += res.modifiedCount;
    }
    if (stamped !== chosen.length) {
      throw new AppError(httpStatus.CONFLICT, 'Your earnings changed while the request was made. Please try again.', '', '', ERROR_CODE.BALANCE_CHANGED);
    }

    return {
      created: true as const,
      withdrawalId: String(created._id),
      requestedPaise: input.amountPaise,
      amountPaise: payoutPaise,
      recoverySettledPaise: applied,
      earningsClaimed: chosen.length,
      status: created.status,
      destination: publicDestination(destination),
    };
  });

// -------------------------------------------------------------------- admin

const list = async (query: { status?: string; doctorId?: string; from?: Date; to?: Date; page: number; limit: number }) => {
  const filter: Record<string, unknown> = {};
  if (query.status) filter.status = query.status;
  if (query.doctorId) filter.doctorId = new Types.ObjectId(query.doctorId);
  if (query.from || query.to) {
    filter.requestedAt = { ...(query.from ? { $gte: query.from } : {}), ...(query.to ? { $lte: query.to } : {}) };
  }
  const [total, found] = await Promise.all([
    WithdrawalRequest.countDocuments(filter),
    // Status is a string, so sorting on it is alphabetical ('paid' < 'pending'). Rank pending explicitly:
    // pending first, then oldest first.
    WithdrawalRequest.aggregate([
      { $match: filter },
      { $addFields: { _pendingRank: { $cond: [{ $eq: ['$status', 'pending'] }, 0, 1] } } },
      { $sort: { _pendingRank: 1, requestedAt: 1, _id: 1 } },
      { $skip: (query.page - 1) * query.limit },
      { $limit: query.limit },
      { $project: { _pendingRank: 0 } },
    ]),
  ]);
  const populated = await WithdrawalRequest.populate(found, { path: 'doctorId', select: 'userId payoutMode' });
  // Whose request it is (dashboard gap 2): doctorId keeps its shape ({ _id, userId }); `doctor` adds
  // the name and contact details, read in one query for the page.
  const userIds = populated.map((r) => (r.doctorId as unknown as { userId?: unknown } | null)?.userId).filter(Boolean);
  const users = await User.find({ _id: { $in: userIds } }).select('name email phone profileImage').lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const rows = populated.map((r) => {
    const d = r.doctorId as unknown as { _id: unknown; userId?: unknown; payoutMode?: string } | null;
    const u = d?.userId ? userById.get(String(d.userId)) : undefined;
    return {
      ...r,
      doctor: d
        ? {
            id: String(d._id),
            userId: d.userId ? String(d.userId) : null,
            name: u?.name ?? '',
            email: u?.email ?? null,
            phone: u?.phone || null,
            profileImage: u?.profileImage || null,
            payoutMode: d.payoutMode ?? null,
          }
        : null,
    };
  });
  return { rows, meta: { page: query.page, limit: query.limit, total, totalPage: Math.max(1, Math.ceil(total / query.limit)) } };
};

/**
 * ONE session (a seventh money transaction, see CLAUDE.md): the request, the earnings that funded it, and
 * any debt it had settled change together.
 *   paid     -> the funding earnings become `withdrawn`
 *   rejected -> the claim is cleared from the earnings that are still `released`, and the debt this
 *               request had settled is owed again
 * Deciding twice is a 409, and two admins deciding at once cannot both win.
 */
const decide = async (actor: Actor, requestId: string, input: WithdrawalDecisionInput) => {
  if (!Types.ObjectId.isValid(requestId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid withdrawal id');

  return runInTransaction(async (session) => {
    const now = new Date();
    const decided = await WithdrawalRequest.findOneAndUpdate(
      { _id: requestId, status: WS.PENDING },
      {
        $set: {
          status: input.decision === 'paid' ? WS.PAID : WS.REJECTED,
          decidedBy: actor.userId,
          decidedAt: now,
          ...(input.decision === 'paid' ? { referenceNo: input.referenceNo } : { rejectionReason: input.reason }),
        },
      },
      { new: true, session },
    );
    if (!decided) {
      const exists = await WithdrawalRequest.exists({ _id: requestId }).session(session);
      throw exists
        ? new AppError(httpStatus.CONFLICT, 'This withdrawal has already been decided')
        : new AppError(httpStatus.NOT_FOUND, 'Withdrawal not found');
    }

    let earningsTouched = 0;
    let debtReopenedPaise = 0;
    if (input.decision === 'paid') {
      const r = await DoctorEarning.updateMany(
        { withdrawalRequestId: decided._id, status: ES.RELEASED },
        { $set: { status: ES.WITHDRAWN } },
        { session },
      );
      earningsTouched = r.modifiedCount;
    } else {
      debtReopenedPaise = await recoveryService.reopenForRejectedWithdrawal(session, decided._id);
      const r = await DoctorEarning.updateMany(
        { withdrawalRequestId: decided._id, status: ES.RELEASED },
        { $set: { withdrawalRequestId: null } },
        { session },
      );
      earningsTouched = r.modifiedCount;
    }

    const doctor = await Doctor.findById(decided.doctorId).select('userId').session(session).lean();
    if (doctor) {
      await outboxService.addEvents(session, [
        {
          type: OUTBOX_EVENT_TYPE.WITHDRAWAL_DECIDED_DOCTOR_NOTICE,
          dedupeKey: `withdrawal:${decided._id}:decided`,
          payload: {
            userId: String(doctor.userId),
            requestId: String(decided._id),
            status: decided.status,
            amountPaise: decided.amountPaise,
            referenceNo: decided.referenceNo ?? null,
            reason: decided.rejectionReason ?? null,
          },
        },
      ]);
    }

    return {
      withdrawalId: String(decided._id),
      status: decided.status,
      amountPaise: decided.amountPaise,
      referenceNo: decided.referenceNo ?? null,
      rejectionReason: decided.rejectionReason ?? null,
      earningsUpdated: earningsTouched,
      debtReopenedPaise,
    };
  });
};

export const withdrawalService = { earnings, mine, request, replayByKey, list, decide };
