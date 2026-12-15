// Refunds: ONE shared, full-only, transactional code path, used by the admin endpoint and (in
// Phase 7) the prescription-expiry job. Both share the ledger key `call:<callId>:refund`, so a
// call is refunded at most once by either.
//
// Inside one session it:
//   1. credits the patient the FULL charge the ledger recorded for the call (no amount is
//      ever accepted; the original charge entry is untouched);
//   2. takes the call's DoctorEarning out of what the doctor can be paid:
//        held                       -> forfeited
//        released, unclaimed        -> reversed
//        released, in a PENDING     -> reversed, and the request is reduced by that amount
//          withdrawal request          (cancelled, a system status, if it reaches zero)
//        withdrawn / request PAID   -> reversed, and the doctor owes it back (recovery)
//      Only the doctor's NET earning is reversed or recovered. The platform absorbs its own
//      commission. The earning row is kept, and every change adds an append-only
//      DoctorLedgerAdjustment pointing at the earning and at the refund entry.
//      90-DAY RULE (client 2026-12-15): if the call ended more than recoveryPeriodDays before the
//      refund, a released or withdrawn earning is FINAL: nothing is reversed or recovered, the
//      platform absorbs the refund, and a `reversal_waived` adjustment records it. An admin can
//      later claw it back for fraud or a technical error (clawback below). A held earning is
//      still forfeited: without a prescription it was never the doctor's;
//   3. queues the patient and doctor notices in the outbox (delivered after commit).
// A refund is never blocked because of a withdrawal.
import httpStatus from 'http-status';
import { ClientSession, HydratedDocument, Types } from 'mongoose';
import AppError from '../../error/AppError';
import { runInTransaction } from '../../../shared/transaction';
import { Call } from '../call/call.model';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { TDoctorEarning } from '../doctorEarning/doctorEarning.interface';
import { DOCTOR_EARNING_STATUS as ES } from '../doctorEarning/doctorEarning.constants';
import { recoveryPeriodDaysIn, recoveryService } from '../doctorEarning/recovery.service';
import {
  DOCTOR_ADJUSTMENT_TYPE,
  DoctorLedgerAdjustment,
} from '../doctorLedgerAdjustment/doctorLedgerAdjustment.model';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { walletService } from '../wallet/wallet.service';
import { WalletLedger } from '../wallet/walletLedger.model';
import { WALLET_LEDGER_DIRECTION, WALLET_LEDGER_TYPE } from '../wallet/walletLedger.constants';
import { WithdrawalRequest } from '../withdrawalRequest/withdrawalRequest.model';
import { WITHDRAWAL_REQUEST_STATUS as WS } from '../withdrawalRequest/withdrawalRequest.constants';

export const chargeKey = (callId: string) => `call:${callId}:charge`;
export const refundKey = (callId: string) => `call:${callId}:refund`;

export type RefundSource = 'admin' | 'prescription_expiry';

export interface RefundInput {
  callId: string;
  source: RefundSource;
  reason: string;
  note?: string;
  /** The admin's user id; null for the system (the expiry job). */
  refundedBy: string | null;
  /** Expiry path: also set the call's prescriptionStatus to 'expired' in the same session. */
  markPrescriptionExpired?: boolean;
  /**
   * Expiry path: refund ONLY if the prescription is still pending, decided INSIDE the session. A
   * prescription submitted a moment earlier must win; it has released the doctor's earning and an
   * expiry refund would wrongly reverse it.
   */
  requirePrescriptionPending?: boolean;
}

/** Thrown inside the session when requirePrescriptionPending is set and it no longer is. */
export class PrescriptionNotPendingError extends Error {
  constructor() {
    super('prescription is no longer pending');
    this.name = 'PrescriptionNotPendingError';
  }
}

export type EarningAction = 'none' | 'forfeited' | 'reversed' | 'waived';

export interface EarningOutcome {
  action: EarningAction;
  earningId: string | null;
  earningNetPaise: number;
  /** Net removed from what the doctor can be paid (0 when forfeited or nothing existed). */
  reversedPaise: number;
  /** Part of the reversal absorbed from money not yet paid out. */
  recoveredNowPaise: number;
  /** Part already paid out: the doctor owes this back. */
  newRecoveryPaise: number;
  totalOutstandingRecoveryPaise: number;
  withdrawalRequestId: string | null;
  withdrawalRequestReducedByPaise: number;
  withdrawalRequestCancelled: boolean;
}

export interface RefundResult {
  refundEntryId: string;
  callId: string;
  amountPaise: number;
  balanceAfterPaise: number;
  earning: EarningOutcome;
}

const noEarning = (): EarningOutcome => ({
  action: 'none',
  earningId: null,
  earningNetPaise: 0,
  reversedPaise: 0,
  recoveredNowPaise: 0,
  newRecoveryPaise: 0,
  totalOutstandingRecoveryPaise: 0,
  withdrawalRequestId: null,
  withdrawalRequestReducedByPaise: 0,
  withdrawalRequestCancelled: false,
});

type EarningDoc = HydratedDocument<TDoctorEarning>;

/** Who and why, for the adjustment rows a settlement writes. */
interface SettleContext {
  note: string;
  createdBy: string | null;
  metadata?: Record<string, unknown>;
}

const DAY_MS = 24 * 3600 * 1000;

/**
 * The call's age for the 90-day rule: from when it ended (the ObjectId time if endedAt is missing)
 * to `now`. True when it is past the recovery period. null period = disabled = never past.
 */
const isPastRecoveryPeriod = (
  call: { _id: Types.ObjectId; endedAt?: Date | null },
  days: number | null,
  now: Date,
): boolean => {
  if (days === null) return false;
  const endedAt = call.endedAt ?? call._id.getTimestamp();
  return now.getTime() > endedAt.getTime() + days * DAY_MS;
};

/**
 * Refund after the recovery period: the doctor keeps a released or withdrawn earning. The row is
 * stamped (clawbackWaivedAt) and a `reversal_waived` adjustment records what the platform absorbed.
 */
const waiveEarning = async (
  session: ClientSession,
  earning: EarningDoc,
  refundEntry: { _id: Types.ObjectId },
  ctx: SettleContext,
  meta: { recoveryPeriodDays: number; callEndedAt: Date },
): Promise<EarningOutcome> => {
  const now = new Date();
  const res = await DoctorEarning.updateOne(
    { _id: earning._id, status: earning.status, clawbackWaivedAt: null },
    { $set: { clawbackWaivedAt: now } },
    { session },
  );
  if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Earning changed during the refund');
  if (earning.netPaise > 0) {
    await DoctorLedgerAdjustment.create(
      [
        {
          doctorId: earning.doctorId,
          earningId: earning._id,
          callId: earning.callId,
          type: DOCTOR_ADJUSTMENT_TYPE.REVERSAL_WAIVED,
          amountPaise: earning.netPaise,
          refundLedgerEntryId: refundEntry._id,
          withdrawalRequestId: earning.withdrawalRequestId ?? null,
          idempotencyKey: `earning:${earning._id}:waived`,
          createdBy: ctx.createdBy,
          note: `${ctx.note} (after the ${meta.recoveryPeriodDays}-day recovery period: the doctor keeps it, the platform absorbs it)`,
          metadata: { fromStatus: earning.status, recoveryPeriodDays: meta.recoveryPeriodDays, callEndedAt: meta.callEndedAt },
        },
      ],
      { session },
    );
  }
  return {
    ...noEarning(),
    action: 'waived',
    earningId: String(earning._id),
    earningNetPaise: earning.netPaise,
  };
};

const settleEarning = async (
  session: ClientSession,
  earning: EarningDoc,
  refundEntry: { _id: Types.ObjectId },
  ctx: SettleContext,
): Promise<EarningOutcome> => {
  const net = earning.netPaise;
  const out = { ...noEarning(), earningId: String(earning._id), earningNetPaise: net };
  const now = new Date();

  // held: it was never payable, so it is forfeited, not reversed.
  if (earning.status === ES.HELD) {
    const res = await DoctorEarning.updateOne(
      { _id: earning._id, status: ES.HELD },
      { $set: { status: ES.FORFEITED, forfeitedAt: now } },
      { session },
    );
    if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Earning changed during the refund');
    return { ...out, action: 'forfeited' };
  }

  // already out of the doctor's reach (an earlier forfeit or reversal): nothing to undo.
  if (earning.status === ES.FORFEITED || earning.status === ES.REVERSED) return out;

  // released or withdrawn: work out how much of it is still unpaid.
  let recovery = 0;
  let requestReducedBy = 0;
  let requestCancelled = false;
  const requestId = earning.withdrawalRequestId ? String(earning.withdrawalRequestId) : null;

  if (earning.status === ES.WITHDRAWN) {
    recovery = net;
  } else if (earning.withdrawalRequestId) {
    const request = await WithdrawalRequest.findById(earning.withdrawalRequestId).session(session);
    if (request?.status === WS.PAID) {
      recovery = net; // the money has gone out
    } else if (request?.status === WS.PENDING) {
      // A refund is never blocked by a withdrawal. The request can be smaller than the earnings
      // it claims (Phase 7 funds payout PLUS the recovery it settles), so reduce by what the
      // request actually pays, never below zero.
      requestReducedBy = Math.min(net, request.amountPaise);
      const left = request.amountPaise - requestReducedBy;
      requestCancelled = left === 0;
      const r = await WithdrawalRequest.updateOne(
        { _id: request._id, status: WS.PENDING, amountPaise: request.amountPaise },
        {
          $set: {
            amountPaise: left,
            ...(requestCancelled && {
              status: WS.CANCELLED,
              rejectionReason: 'Every earning funding this request was refunded',
              decidedAt: now,
            }),
          },
        },
        { session },
      );
      if (r.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Withdrawal request changed during the refund');
    }
    // rejected or missing request: a dangling claim, treated as unclaimed released money.
  }

  const res = await DoctorEarning.updateOne(
    { _id: earning._id, status: earning.status },
    { $set: { status: ES.REVERSED, reversedAt: now, recoveryPaise: recovery } },
    { session },
  );
  if (res.modifiedCount !== 1) throw new AppError(httpStatus.CONFLICT, 'Earning changed during the refund');

  const base = {
    doctorId: earning.doctorId,
    earningId: earning._id,
    callId: earning.callId,
    refundLedgerEntryId: refundEntry._id,
    createdBy: ctx.createdBy,
  };
  const adjustments: Array<Record<string, unknown>> = [
    {
      ...base,
      type: DOCTOR_ADJUSTMENT_TYPE.EARNING_REVERSAL,
      amountPaise: net,
      withdrawalRequestId: earning.withdrawalRequestId ?? null,
      idempotencyKey: `earning:${earning._id}:reversal`,
      note: ctx.note,
      metadata: { fromStatus: earning.status, requestReducedByPaise: requestReducedBy, requestCancelled, ...ctx.metadata },
    },
  ];
  if (recovery > 0) {
    adjustments.push({
      ...base,
      type: DOCTOR_ADJUSTMENT_TYPE.RECOVERY_RECORDED,
      amountPaise: recovery,
      withdrawalRequestId: earning.withdrawalRequestId ?? null,
      idempotencyKey: `earning:${earning._id}:recovery`,
      note: 'Already paid out: to be recovered from future withdrawals',
      metadata: { ...ctx.metadata },
    });
  }
  await DoctorLedgerAdjustment.create(adjustments, { session, ordered: true });

  return {
    ...out,
    action: 'reversed',
    reversedPaise: net,
    recoveredNowPaise: net - recovery,
    newRecoveryPaise: recovery,
    withdrawalRequestId: requestId,
    withdrawalRequestReducedByPaise: requestReducedBy,
    withdrawalRequestCancelled: requestCancelled,
  };
};

/**
 * The refund, inside the CALLER's session. Throws E11000 (idempotency key) if the call was
 * already refunded; nothing else of this function has then been committed.
 *
 * Everything it decides on is read here, inside the session, never before it: a prescription
 * submit or a withdrawal request can change the earning at the same moment. All of them write
 * the same DoctorEarning document, so a write conflict makes the loser re-run on a fresh
 * snapshot. The callback touches only the database (it is re-run on a transient error).
 */
export const refundCallInSession = async (session: ClientSession, input: RefundInput): Promise<RefundResult> => {
  const call = await Call.findById(input.callId).select('_id patientId doctorId prescriptionStatus endedAt').session(session).lean();
  if (!call) throw new AppError(httpStatus.NOT_FOUND, 'Call not found');
  if (input.requirePrescriptionPending && call.prescriptionStatus !== 'pending') throw new PrescriptionNotPendingError();

  // The ledger, not the call document, says what was charged.
  const charge = await WalletLedger.findOne({ idempotencyKey: chargeKey(input.callId) }).session(session).lean();
  if (!charge) throw new AppError(httpStatus.CONFLICT, 'This call has no charge to refund');
  if (String(charge.userId) !== String(call.patientId)) {
    throw new AppError(httpStatus.CONFLICT, 'The recorded charge does not belong to the call patient');
  }

  // 1. The patient gets the whole charge back. The unique key makes a second refund impossible.
  const refund = await walletService.append(session, {
    userId: charge.userId,
    type: WALLET_LEDGER_TYPE.REFUND,
    direction: WALLET_LEDGER_DIRECTION.CREDIT,
    amountPaise: charge.amountPaise,
    idempotencyKey: refundKey(input.callId),
    referenceType: 'call',
    referenceId: call._id,
    description: `Refund: ${input.reason}`,
    metadata: {
      source: input.source,
      reason: input.reason,
      note: input.note ?? '',
      refundedBy: input.refundedBy,
      chargeEntryId: String(charge._id),
    },
  });

  // 2. The doctor's side. Past the recovery period a released / withdrawn earning is final.
  const earningDoc = await DoctorEarning.findOne({ callId: call._id }).session(session);
  const ctx: SettleContext = { note: `Refund (${input.source}): ${input.reason}`, createdBy: input.refundedBy };
  let earning = noEarning();
  if (earningDoc) {
    const payable = earningDoc.status === ES.RELEASED || earningDoc.status === ES.WITHDRAWN;
    const days = payable ? await recoveryPeriodDaysIn(session) : null;
    if (payable && isPastRecoveryPeriod(call, days, new Date())) {
      earning = await waiveEarning(session, earningDoc, refund, ctx, {
        recoveryPeriodDays: days as number,
        callEndedAt: call.endedAt ?? call._id.getTimestamp(),
      });
    } else {
      earning = await settleEarning(session, earningDoc, refund, ctx);
    }
  }
  earning.totalOutstandingRecoveryPaise = await recoveryService.outstandingForDoctor(call.doctorId, session);

  if (input.markPrescriptionExpired) {
    await Call.updateOne({ _id: call._id, prescriptionStatus: 'pending' }, { $set: { prescriptionStatus: 'expired' } }, { session });
  }

  // 3. Notices, queued in this session so they exist if and only if the money moved.
  const doctor = await Doctor.findById(call.doctorId).select('userId').session(session).lean();
  const reference = refundKey(input.callId);
  await outboxService.addEvents(session, [
    {
      type: OUTBOX_EVENT_TYPE.REFUND_PATIENT_NOTICE,
      dedupeKey: `${reference}:patient`,
      payload: {
        userId: String(call.patientId),
        callId: input.callId,
        amountPaise: refund.amountPaise,
        status: 'completed',
        reference,
        refundEntryId: String(refund._id),
      },
    },
    ...(doctor
      ? [
          {
            type: OUTBOX_EVENT_TYPE.REFUND_DOCTOR_NOTICE,
            dedupeKey: `${reference}:doctor`,
            payload: {
              userId: String(doctor.userId),
              callId: input.callId,
              earningId: earning.earningId,
              action: earning.action,
              earningNetPaise: earning.earningNetPaise,
              reversedPaise: earning.reversedPaise,
              recoveredNowPaise: earning.recoveredNowPaise,
              newRecoveryPaise: earning.newRecoveryPaise,
              totalOutstandingRecoveryPaise: earning.totalOutstandingRecoveryPaise,
              withdrawalRequestReducedByPaise: earning.withdrawalRequestReducedByPaise,
              withdrawalRequestCancelled: earning.withdrawalRequestCancelled,
            },
          },
        ]
      : []),
  ]);

  return {
    refundEntryId: String(refund._id),
    callId: input.callId,
    amountPaise: refund.amountPaise,
    balanceAfterPaise: refund.balanceAfterPaise,
    earning,
  };
};

/** Admin entry point. A second refund of the same call is a 409. */
const refundCall = async (
  actor: { userId: string },
  input: { callId: string; reason: string; note?: string },
): Promise<RefundResult> => {
  if (!Types.ObjectId.isValid(input.callId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid call id');
  try {
    return await runInTransaction((session) =>
      refundCallInSession(session, { ...input, source: 'admin', refundedBy: actor.userId }),
    );
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, 'This call has already been refunded');
    }
    throw err;
  }
};

/**
 * Expiry-job entry point (Phase 7 will call it). Already refunded is a success, not an error:
 * an admin may have refunded first, and the job must be safely repeatable.
 */
const refundCallForExpiry = async (callId: string): Promise<RefundResult | { alreadyRefunded: true } | { skipped: true }> => {
  try {
    return await runInTransaction((session) =>
      refundCallInSession(session, {
        callId,
        source: 'prescription_expiry',
        reason: 'Prescription not submitted in time',
        refundedBy: null,
        markPrescriptionExpired: true,
        requirePrescriptionPending: true,
      }),
    );
  } catch (err) {
    // The prescription was submitted (or the call already expired) in the meantime: nothing to do.
    if (err instanceof PrescriptionNotPendingError) return { skipped: true };
    if ((err as { code?: number }).code === 11000) {
      // Already refunded (an admin got there first). The prescription state must still converge,
      // or the call would stay `pending` forever.
      await Call.updateOne({ _id: callId, prescriptionStatus: 'pending' }, { $set: { prescriptionStatus: 'expired' } });
      return { alreadyRefunded: true };
    }
    throw err;
  }
};

export const CLAWBACK_REASON = { FRAUD: 'fraud', TECHNICAL_ERROR: 'technical_error' } as const;
export type TClawbackReason = (typeof CLAWBACK_REASON)[keyof typeof CLAWBACK_REASON];

/**
 * Admin-only manual clawback of an earning whose refund was waived by the 90-day rule, for fraud
 * or a technical error. Applies, now, exactly what the refund skipped (settleEarning: reversed;
 * a pending withdrawal is reduced; money already paid out becomes a recovery), in ONE transaction
 * with the doctor's notice. It reuses the refund's adjustment keys (`earning:<id>:reversal` /
 * `:recovery`), so an earning is reversed at most once by either path. Audit: the adjustment rows
 * carry the admin (createdBy), the reason and the note. No amount is accepted: it is always the
 * whole net earning, like the refund it completes.
 */
const clawback = async (
  actor: { userId: string },
  input: { earningId: string; reason: TClawbackReason; note: string },
): Promise<EarningOutcome & { callId: string }> => {
  if (!Types.ObjectId.isValid(input.earningId)) throw new AppError(httpStatus.BAD_REQUEST, 'Invalid earning id');
  try {
    return await runInTransaction(async (session) => {
      const earning = await DoctorEarning.findById(input.earningId).session(session);
      if (!earning) throw new AppError(httpStatus.NOT_FOUND, 'Earning not found');
      if (!earning.clawbackWaivedAt) {
        throw new AppError(httpStatus.CONFLICT, 'Only an earning whose refund was waived after the recovery period can be clawed back');
      }
      if (earning.status !== ES.RELEASED && earning.status !== ES.WITHDRAWN) {
        throw new AppError(httpStatus.CONFLICT, 'This earning has already been clawed back');
      }
      const callId = String(earning.callId);
      const refundEntry = await WalletLedger.findOne({ idempotencyKey: refundKey(callId) }).select('_id').session(session).lean();
      if (!refundEntry) throw new AppError(httpStatus.CONFLICT, 'The call has no refund on record');

      const outcome = await settleEarning(session, earning, refundEntry, {
        note: `Clawback (${input.reason}): ${input.note}`,
        createdBy: actor.userId,
        metadata: { clawback: true, clawbackReason: input.reason, waivedAt: earning.clawbackWaivedAt },
      });
      outcome.totalOutstandingRecoveryPaise = await recoveryService.outstandingForDoctor(earning.doctorId, session);

      const doctor = await Doctor.findById(earning.doctorId).select('userId').session(session).lean();
      if (doctor) {
        await outboxService.addEvents(session, [
          {
            type: OUTBOX_EVENT_TYPE.REFUND_DOCTOR_NOTICE,
            dedupeKey: `${refundKey(callId)}:clawback:doctor`,
            payload: {
              userId: String(doctor.userId),
              callId,
              earningId: outcome.earningId,
              action: outcome.action,
              earningNetPaise: outcome.earningNetPaise,
              reversedPaise: outcome.reversedPaise,
              recoveredNowPaise: outcome.recoveredNowPaise,
              newRecoveryPaise: outcome.newRecoveryPaise,
              totalOutstandingRecoveryPaise: outcome.totalOutstandingRecoveryPaise,
              withdrawalRequestReducedByPaise: outcome.withdrawalRequestReducedByPaise,
              withdrawalRequestCancelled: outcome.withdrawalRequestCancelled,
              clawbackReason: input.reason,
            },
          },
        ]);
      }
      return { ...outcome, callId };
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError(httpStatus.CONFLICT, 'This earning has already been clawed back');
    }
    throw err;
  }
};

export const refundService = { refundCall, refundCallForExpiry, clawback };
