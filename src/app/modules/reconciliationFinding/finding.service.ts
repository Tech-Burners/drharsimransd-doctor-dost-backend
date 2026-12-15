// Conditions and admin reads for ReconciliationFinding (Task 9.11).
//
// A CONDITION is an ongoing state (the Razorpay API is down), not a one-off event. raiseCondition
// keeps at most ONE open finding per conditionKey (unique partial index): a repeat while it is open
// only bumps lastSeenAt / occurrences, so it is emailed once. clearCondition closes it when the
// state recovers; the next outage opens a new finding and therefore a new email.
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import { ReconciliationFinding } from './reconciliationFinding.model';
import { TReconciliationSeverity } from './reconciliationFinding.interface';
import { AlertDigest } from './alertDigest.model';

const isDuplicateKey = (err: unknown) => (err as { code?: number })?.code === 11000;

export interface RaiseConditionInput {
  conditionKey: string;
  checkName: string;
  severity: TReconciliationSeverity;
  detail: Record<string, unknown>;
  entityType?: string;
  now?: Date;
}

/** Open the condition, or record a repeat of the open one. Returns whether a NEW finding opened. */
const raiseCondition = async (input: RaiseConditionInput): Promise<{ created: boolean; findingId: string }> => {
  const now = input.now ?? new Date();
  const bump = () =>
    ReconciliationFinding.findOneAndUpdate(
      { conditionKey: input.conditionKey, conditionOpen: true },
      { $set: { lastSeenAt: now }, $inc: { occurrences: 1 } },
      { new: true },
    ).lean();

  const open = await bump();
  if (open) return { created: false, findingId: String(open._id) };
  try {
    const f = await ReconciliationFinding.create({
      runAt: now,
      checkName: input.checkName,
      severity: input.severity,
      entityType: input.entityType,
      entityId: null,
      detail: input.detail,
      conditionKey: input.conditionKey,
      conditionOpen: true,
      lastSeenAt: now,
      occurrences: 1,
    });
    return { created: true, findingId: String(f._id) };
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const again = await bump(); // opened concurrently: count this as a repeat
    return { created: false, findingId: String(again?._id ?? '') };
  }
};

/** The condition recovered: close its open finding (system resolution, resolvedBy null). */
const clearCondition = async (conditionKey: string, now: Date = new Date()): Promise<boolean> => {
  const r = await ReconciliationFinding.updateOne(
    { conditionKey, conditionOpen: true },
    { $set: { conditionOpen: false, resolvedAt: now, lastSeenAt: now } },
  );
  return r.modifiedCount > 0;
};

// ------------------------------------------------------------------ admin reads
export interface FindingListQuery {
  page: number;
  limit: number;
  severity?: TReconciliationSeverity;
  checkName?: string;
  resolved?: boolean;
  alerted?: boolean;
  from?: Date;
  to?: Date;
}

const pageMeta = (q: { page: number; limit: number }, total: number) => ({
  page: q.page,
  limit: q.limit,
  total,
  totalPage: Math.max(1, Math.ceil(total / q.limit)),
});

const listFindings = async (q: FindingListQuery) => {
  const filter: Record<string, unknown> = {};
  if (q.severity) filter.severity = q.severity;
  if (q.checkName) filter.checkName = q.checkName;
  if (q.resolved !== undefined) filter.resolvedAt = q.resolved ? { $ne: null } : null;
  if (q.alerted !== undefined) filter.alertedAt = q.alerted ? { $ne: null } : null;
  if (q.from || q.to) filter.runAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  const [total, rows] = await Promise.all([
    ReconciliationFinding.countDocuments(filter),
    ReconciliationFinding.find(filter)
      .sort({ runAt: -1, _id: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
  ]);
  return { rows, meta: pageMeta(q, total) };
};

const getFinding = async (id: string) => {
  if (!Types.ObjectId.isValid(id)) throw new AppError(httpStatus.NOT_FOUND, 'Finding not found');
  const f = await ReconciliationFinding.findById(id).lean();
  if (!f) throw new AppError(httpStatus.NOT_FOUND, 'Finding not found');
  return f;
};

const listDigests = async (q: { page: number; limit: number }) => {
  const [total, rows] = await Promise.all([
    AlertDigest.countDocuments({}),
    AlertDigest.find({})
      .sort({ runAt: -1, _id: -1 })
      .skip((q.page - 1) * q.limit)
      .limit(q.limit)
      .lean(),
  ]);
  return { rows, meta: pageMeta(q, total) };
};

export const findingService = { raiseCondition, clearCondition, listFindings, getFinding, listDigests };
