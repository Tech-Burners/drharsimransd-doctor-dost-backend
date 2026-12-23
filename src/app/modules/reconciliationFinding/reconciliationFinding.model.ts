// Findings written by the nightly reconciliation, the overdue-call sweep, the payment webhook and
// the outbox. Append-only apart from resolution (resolvedAt / resolvedBy), alert bookkeeping
// (alertedAt, alertDigestId, alertAttempts, lastAlertError, notifiedAt: Task 9.11) and, for a
// condition, lastSeenAt / occurrences / conditionOpen. No soft delete.
import { model, Schema } from 'mongoose';
import {
  TReconciliationFinding,
  ReconciliationFindingModel,
} from './reconciliationFinding.interface';
import { RECONCILIATION_SEVERITY } from './reconciliationFinding.constants';

const reconciliationFindingSchema = new Schema<
  TReconciliationFinding,
  ReconciliationFindingModel
>(
  {
    runAt: { type: Date, required: true },
    checkName: { type: String, required: true },
    severity: {
      type: String,
      enum: Object.values(RECONCILIATION_SEVERITY),
      required: true,
    },
    entityType: { type: String },
    entityId: { type: Schema.Types.ObjectId, default: null },
    detail: { type: Schema.Types.Mixed, required: true },
    alertedAt: { type: Date, default: null },
    alertDigestId: { type: Schema.Types.ObjectId, ref: 'AlertDigest', default: null },
    alertAttempts: { type: Number, default: 0, min: 0 },
    lastAlertError: { type: String, default: null },
    notifiedAt: { type: Date, default: null },
    conditionKey: { type: String, default: null },
    conditionOpen: { type: Boolean, default: false },
    lastSeenAt: { type: Date, default: null },
    occurrences: { type: Number, default: 1, min: 1 },
    dedupeKey: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { strict: true },
);

reconciliationFindingSchema.index({ runAt: -1, severity: 1 });
reconciliationFindingSchema.index({ resolvedAt: 1, severity: 1 });
// Alert run: unresolved, not yet emailed / notified.
reconciliationFindingSchema.index({ resolvedAt: 1, alertedAt: 1, severity: 1 });
reconciliationFindingSchema.index({ resolvedAt: 1, notifiedAt: 1, severity: 1 });
// One OPEN finding per condition: a repeat while it is open cannot create (and email) another.
reconciliationFindingSchema.index(
  { conditionKey: 1 },
  { unique: true, partialFilterExpression: { conditionOpen: true } },
);

// One finding per observed Razorpay reconciliation fact, ever (resolved or not): re-run safe.
reconciliationFindingSchema.index(
  { dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);

export const ReconciliationFinding = model<
  TReconciliationFinding,
  ReconciliationFindingModel
>('ReconciliationFinding', reconciliationFindingSchema);
