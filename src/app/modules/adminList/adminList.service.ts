// Admin lists (Phase 9). Read-only, paginated, filterable. Every row is projected explicitly:
// no password, token version, bank account, PAN, Agora credentials or storage paths leave here.
// Money is integer paise; the wallet balance is the cache, shown for display only (hard rule 2).
import { PipelineStage, Types } from 'mongoose';
import { User } from '../user/user.model';
import { USER_ROLE } from '../user/user.constants';
import { Doctor } from '../doctor/doctor.model';
import { Wallet } from '../wallet/wallet.model';
import { Call } from '../call/call.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { PaymentOrder } from '../payment/paymentOrder.model';
import {
  CallsQuery,
  DoctorsQuery,
  PatientsQuery,
  PaymentOrdersQuery,
  TransactionsQuery,
} from './adminList.validation';

type Base = { page: number; limit: number; from?: Date; to?: Date; sort: 'newest' | 'oldest' };

const meta = (q: Base, total: number) => ({
  page: q.page,
  limit: q.limit,
  total,
  totalPage: Math.max(1, Math.ceil(total / q.limit)),
});

const dateRange = (q: Base) => {
  if (!q.from && !q.to) return undefined;
  const r: { $gte?: Date; $lte?: Date } = {};
  if (q.from) r.$gte = q.from;
  if (q.to) r.$lte = q.to;
  return r;
};

const order = (q: Base) => (q.sort === 'oldest' ? 1 : -1);

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** $match on the joined user document for the free-text search. */
const searchOn = (prefix: string, text?: string): PipelineStage[] => {
  if (!text) return [];
  const re = new RegExp(escapeRegex(text), 'i');
  return [{ $match: { $or: [{ [`${prefix}name`]: re }, { [`${prefix}email`]: re }, { [`${prefix}phone`]: re }] } }];
};

/** Run a pipeline with one $facet: the page of rows plus the total. */
const paged = async <T>(
  model: { aggregate: <R>(p: PipelineStage[]) => Promise<R[]> },
  pipeline: PipelineStage[],
  q: Base,
  sort: Record<string, 1 | -1>,
  project: Record<string, unknown>,
) => {
  const [out] = await model.aggregate<{ rows: T[]; total: { n: number }[] }>([
    ...pipeline,
    {
      $facet: {
        rows: [{ $sort: sort }, { $skip: (q.page - 1) * q.limit }, { $limit: q.limit }, { $project: project }],
        total: [{ $count: 'n' }],
      },
    },
  ]);
  return { rows: out?.rows ?? [], meta: meta(q, out?.total[0]?.n ?? 0) };
};

const lookupUser = (localField: string, as: string): PipelineStage[] => [
  { $lookup: { from: User.collection.name, localField, foreignField: '_id', as } },
  { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: true } },
];

const userBrief = (path: string) => ({
  id: `$${path}._id`,
  name: `$${path}.name`,
  email: `$${path}.email`,
  phone: `$${path}.phone`,
});

// ------------------------------------------------------------------ doctors
const listDoctors = async (q: DoctorsQuery) => {
  const match: Record<string, unknown> = {};
  if (q.approvalStatus) match.approvalStatus = q.approvalStatus;
  if (q.payoutMode) match.payoutMode = q.payoutMode;
  if (q.specialty) match.specialty = q.specialty;
  if (q.isOnline !== undefined) match.isOnline = q.isOnline;
  const created = dateRange(q);
  if (created) match.createdAt = created;

  const userMatch: Record<string, unknown> = {};
  if (q.phoneVerified !== undefined) userMatch['user.phoneVerified'] = q.phoneVerified;
  if (q.userStatus) userMatch['user.status'] = q.userStatus;

  // The soft-delete plugin hides deleted doctors from this aggregate.
  return paged(
    Doctor,
    [
      { $match: match },
      ...lookupUser('userId', 'user'),
      ...(Object.keys(userMatch).length ? [{ $match: userMatch } as PipelineStage] : []),
      ...searchOn('user.', q.q),
    ],
    q,
    { createdAt: order(q), _id: order(q) },
    {
      _id: 0,
      id: '$_id',
      userId: '$user._id',
      name: '$user.name',
      email: '$user.email',
      phone: '$user.phone',
      phoneVerified: '$user.phoneVerified',
      userStatus: '$user.status',
      approvalStatus: 1,
      // While suspended: { suspendedAt, reason, suspendedBy, previousApprovalStatus }; else null.
      suspension: { $ifNull: ['$suspension', null] },
      specialty: 1,
      payoutMode: 1,
      isOnline: 1,
      lastOnlineAt: 1,
      consultationRateDayPaise: 1,
      consultationRateNightPaise: 1,
      commissionPercent: 1,
      ratingAvg: 1,
      ratingCount: 1,
      reviewsPublic: { $ifNull: ['$reviewsPublic', false] },
      createdAt: 1,
    },
  );
};

// ------------------------------------------------------------------ patients
const listPatients = async (q: PatientsQuery) => {
  const match: Record<string, unknown> = { role: USER_ROLE.PATIENT };
  if (q.status) match.status = q.status;
  const created = dateRange(q);
  if (created) match.createdAt = created;

  return paged(
    User,
    [
      { $match: match },
      ...searchOn('', q.q),
      { $lookup: { from: Wallet.collection.name, localField: '_id', foreignField: 'userId', as: 'wallet' } },
      { $unwind: { path: '$wallet', preserveNullAndEmptyArrays: true } },
    ],
    q,
    { createdAt: order(q), _id: order(q) },
    {
      _id: 0,
      id: '$_id',
      name: 1,
      email: 1,
      phone: 1,
      status: 1,
      emailVerified: 1,
      // Display only: the cache of the ledger (hard rule 2).
      walletBalancePaise: { $ifNull: ['$wallet.balancePaise', 0] },
      createdAt: 1,
    },
  );
};

// ------------------------------------------------------------------ calls
const listCalls = async (q: CallsQuery) => {
  const match: Record<string, unknown> = {};
  if (q.status) match.status = q.status;
  if (q.endReason) match.endReason = q.endReason;
  if (q.prescriptionStatus) match.prescriptionStatus = q.prescriptionStatus;
  if (q.patientId) match.patientId = new Types.ObjectId(q.patientId);
  if (q.doctorId) match.doctorId = new Types.ObjectId(q.doctorId);
  if (q.isUrgent !== undefined) match.isUrgent = q.isUrgent;
  if (q.isFreeShortCall !== undefined) match.isFreeShortCall = q.isFreeShortCall;
  if (q.payoutMode) match.payoutModeSnapshot = q.payoutMode;
  const created = dateRange(q);
  if (created) match.createdAt = created;

  return paged(
    Call,
    [
      { $match: match },
      ...lookupUser('patientId', 'patient'),
      { $lookup: { from: Doctor.collection.name, localField: 'doctorId', foreignField: '_id', as: 'doctor' } },
      { $unwind: { path: '$doctor', preserveNullAndEmptyArrays: true } },
      ...lookupUser('doctor.userId', 'doctorUser'),
    ],
    q,
    { createdAt: order(q), _id: order(q) },
    {
      _id: 0,
      id: '$_id',
      status: 1,
      endReason: 1,
      patient: { id: '$patient._id', name: '$patient.name' },
      doctor: { id: '$doctorId', name: '$doctorUser.name' },
      isUrgent: 1,
      timeSlot: 1,
      ratePaisePerMin: 1,
      startedAt: 1,
      answeredAt: 1,
      endedAt: 1,
      durationSeconds: 1,
      billedMinutes: 1,
      isFreeShortCall: 1,
      grossPaise: 1,
      commissionPaise: 1,
      netPaise: 1,
      commissionPercentSnapshot: 1,
      payoutModeSnapshot: 1,
      prescriptionStatus: 1,
      isRecordingAvailable: 1,
      createdAt: 1,
    },
  );
};

// ------------------------------------------------------------------ wallet transactions
const listTransactions = async (q: TransactionsQuery) => {
  const match: Record<string, unknown> = {};
  if (q.type) match.type = q.type;
  if (q.direction) match.direction = q.direction;
  if (q.userId) match.userId = new Types.ObjectId(q.userId);
  if (q.referenceId) match.referenceId = new Types.ObjectId(q.referenceId);
  const created = dateRange(q);
  if (created) match.createdAt = created;

  const [page, totals] = await Promise.all([
    paged(
      WalletLedger,
      [{ $match: match }, ...lookupUser('userId', 'user')],
      q,
      { createdAt: order(q), _id: order(q) },
      {
        _id: 0,
        id: '$_id',
        user: userBrief('user'),
        type: 1,
        direction: 1,
        amountPaise: 1,
        balanceAfterPaise: 1,
        referenceId: 1,
        referenceType: 1,
        description: 1,
        createdAt: 1,
      },
    ),
    // Totals of the whole filtered set, not just the page (integer paise sums).
    WalletLedger.aggregate<{ _id: string; sum: number; n: number }>([
      { $match: match },
      { $group: { _id: '$direction', sum: { $sum: '$amountPaise' }, n: { $sum: 1 } } },
    ]),
  ]);
  const by = new Map(totals.map((t) => [t._id, t]));
  return {
    rows: page.rows,
    meta: {
      ...page.meta,
      totals: {
        creditPaise: by.get('credit')?.sum ?? 0,
        debitPaise: by.get('debit')?.sum ?? 0,
        creditCount: by.get('credit')?.n ?? 0,
        debitCount: by.get('debit')?.n ?? 0,
      },
    },
  };
};

// ------------------------------------------------------------------ payment orders
const listPaymentOrders = async (q: PaymentOrdersQuery) => {
  const match: Record<string, unknown> = {};
  if (q.status) match.status = q.status;
  if (q.userId) match.userId = new Types.ObjectId(q.userId);
  if (q.razorpayOrderId) match.razorpayOrderId = q.razorpayOrderId;
  if (q.razorpayPaymentId) match.razorpayPaymentId = q.razorpayPaymentId;
  const created = dateRange(q);
  if (created) match.createdAt = created;

  return paged(
    PaymentOrder,
    [{ $match: match }, ...lookupUser('userId', 'user')],
    q,
    { createdAt: order(q), _id: order(q) },
    {
      _id: 0,
      id: '$_id',
      user: userBrief('user'),
      amountPaise: 1,
      status: 1,
      razorpayOrderId: 1,
      razorpayPaymentId: 1,
      signatureVerified: 1,
      ledgerEntryId: 1,
      paidAt: 1,
      createdAt: 1,
    },
  );
};

export const adminListService = {
  listDoctors,
  listPatients,
  listCalls,
  listTransactions,
  listPaymentOrders,
};
