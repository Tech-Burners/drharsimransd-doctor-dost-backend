// Admin dashboard totals (dashboard gap 6). Read only, display only: every figure is a plain
// count or sum of existing records, named for what it adds up. Nothing here decides anything.
// Money is integer paise. Day boundaries are IST (shared/time).
import { Call } from '../call/call.model';
import { CALL_STATUS } from '../call/call.constants';
import { Doctor } from '../doctor/doctor.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { VERIFICATION_STATUS } from '../doctorVerification/doctorVerification.constants';
import { RateRequest } from '../rateRequest/rateRequest.model';
import { RATE_REQUEST_STATUS } from '../rateRequest/rateRequest.constants';
import { User } from '../user/user.model';
import { USER_ROLE } from '../user/user.constants';
import { WalletLedger } from '../wallet/walletLedger.model';
import { WALLET_LEDGER_DIRECTION, WALLET_LEDGER_TYPE } from '../wallet/walletLedger.constants';
import { WithdrawalRequest } from '../withdrawalRequest/withdrawalRequest.model';
import { istDayBounds, istDayRange } from '../../../shared/time';

const ENDED = [CALL_STATUS.COMPLETED, CALL_STATUS.ENDED_LOW_BALANCE];
const VERIFICATION_LATE_MS = 48 * 3600 * 1000;

/** Overview cards and the pending badges (the fallback for the admin notices of gap 8). */
const overview = async (now: Date = new Date()) => {
  const today = istDayRange(now);
  const [byApproval, doctorsTotal, onlineNow, patientsTotal, pendingVerifications, lateVerifications, callsToday, callsTodayEnded, pendingWithdrawals, pendingRateRequests] =
    await Promise.all([
      Doctor.aggregate<{ _id: string; count: number }>([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: '$approvalStatus', count: { $sum: 1 } } }]),
      Doctor.countDocuments({}),
      Doctor.countDocuments({ isOnline: true }),
      User.countDocuments({ role: USER_ROLE.PATIENT }),
      DoctorVerification.countDocuments({ status: VERIFICATION_STATUS.PENDING }),
      DoctorVerification.countDocuments({ status: VERIFICATION_STATUS.PENDING, submittedAt: { $lt: new Date(now.getTime() - VERIFICATION_LATE_MS) } }),
      Call.countDocuments({ createdAt: { $gte: today.start, $lt: today.end } }),
      Call.countDocuments({ createdAt: { $gte: today.start, $lt: today.end }, status: { $in: ENDED } }),
      WithdrawalRequest.countDocuments({ status: 'pending' }),
      RateRequest.countDocuments({ status: RATE_REQUEST_STATUS.PENDING }),
    ]);
  return {
    day: today.day,
    doctors: {
      total: doctorsTotal,
      byApprovalStatus: Object.fromEntries(byApproval.map((r) => [r._id ?? 'unknown', r.count])),
      onlineNow,
    },
    patients: { total: patientsTotal },
    verifications: { pending: pendingVerifications, pendingOver48h: lateVerifications },
    callsToday: { total: callsToday, ended: callsTodayEnded },
    pending: { verifications: pendingVerifications, withdrawals: pendingWithdrawals, rateRequests: pendingRateRequests },
  };
};

type Sum = { _id: null; count: number; sum: number };
const sumOf = (rows: Sum[]) => ({ count: rows[0]?.count ?? 0, totalPaise: rows[0]?.sum ?? 0 });

/**
 * Earnings cards for calls that ENDED in the range (IST days, inclusive; all time when omitted),
 * from each call's final billing fields, split by the payout mode snapshotted at call start.
 * Refunds and paid withdrawals are counted by their own dates in the same range.
 */
const earnings = async (q: { from?: string; to?: string }) => {
  const { start, end } = istDayBounds(q.from, q.to);
  const range = (field: string) => (start || end ? { [field]: { ...(start ? { $gte: start } : {}), ...(end ? { $lt: end } : {}) } } : {});

  const [calls, refunds, withdrawals] = await Promise.all([
    Call.aggregate<{ _id: string | null; calls: number; billedCalls: number; freeShortCalls: number; gross: number; commission: number; net: number }>([
      { $match: { status: { $in: ENDED }, ...range('endedAt') } },
      {
        $group: {
          _id: { $ifNull: ['$payoutModeSnapshot', 'commission'] },
          calls: { $sum: 1 },
          billedCalls: { $sum: { $cond: [{ $gt: ['$grossPaise', 0] }, 1, 0] } },
          freeShortCalls: { $sum: { $cond: ['$isFreeShortCall', 1, 0] } },
          gross: { $sum: { $ifNull: ['$grossPaise', 0] } },
          commission: { $sum: { $ifNull: ['$commissionPaise', 0] } },
          net: { $sum: { $ifNull: ['$netPaise', 0] } },
        },
      },
    ]),
    WalletLedger.aggregate<Sum>([
      { $match: { type: WALLET_LEDGER_TYPE.REFUND, direction: WALLET_LEDGER_DIRECTION.CREDIT, ...range('createdAt') } },
      { $group: { _id: null, count: { $sum: 1 }, sum: { $sum: '$amountPaise' } } },
    ]),
    WithdrawalRequest.aggregate<Sum>([
      { $match: { status: 'paid', ...range('decidedAt') } },
      { $group: { _id: null, count: { $sum: 1 }, sum: { $sum: '$amountPaise' } } },
    ]),
  ]);

  const commissionMode = calls.find((c) => c._id === 'commission');
  const retainerMode = calls.find((c) => c._id === 'retainer');
  const all = calls.reduce(
    (a, c) => ({ calls: a.calls + c.calls, billedCalls: a.billedCalls + c.billedCalls, freeShortCalls: a.freeShortCalls + c.freeShortCalls, gross: a.gross + c.gross }),
    { calls: 0, billedCalls: 0, freeShortCalls: 0, gross: 0 },
  );
  const commissionPaise = commissionMode?.commission ?? 0;
  const retainerGrossPaise = retainerMode?.gross ?? 0;

  return {
    range: { from: q.from ?? null, to: q.to ?? null },
    calls: { total: all.calls, billed: all.billedCalls, freeShortCalls: all.freeShortCalls },
    grossRevenuePaise: all.gross,
    commissionMode: {
      calls: commissionMode?.calls ?? 0,
      grossPaise: commissionMode?.gross ?? 0,
      commissionPaise,
      doctorNetPaise: commissionMode?.net ?? 0,
    },
    retainerMode: { calls: retainerMode?.calls ?? 0, grossPaise: retainerGrossPaise },
    // Commission on commission-mode calls plus the whole charge of retainer-mode calls (decision 42).
    platformSharePaise: commissionPaise + retainerGrossPaise,
    refunds: sumOf(refunds),
    withdrawalsPaid: sumOf(withdrawals),
  };
};

export const adminStatsService = { overview, earnings };
