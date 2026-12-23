import { Model, Types } from 'mongoose';

export type TReconciliationSeverity = 'info' | 'warning' | 'critical';

export interface TReconciliationFinding {
  runAt: Date;
  checkName: string;
  severity: TReconciliationSeverity;
  entityType?: string;
  entityId: Types.ObjectId | null;
  detail: unknown;
  /** Emailed in a digest (Task 9.11). Set once; a finding is never emailed twice. */
  alertedAt: Date | null;
  /** The digest that emailed it. */
  alertDigestId: Types.ObjectId | null;
  /** Failed email attempts are counted here; the finding stays unalerted and is retried. */
  alertAttempts: number;
  lastAlertError: string | null;
  /** In-app admin notification queued (separate from email, so a failed email never repeats it). */
  notifiedAt: Date | null;
  /**
   * An ongoing CONDITION (e.g. the Razorpay API is down) rather than a one-off event: at most
   * one open finding per conditionKey, so it is alerted once until it clears (resolvedAt).
   */
  conditionKey: string | null;
  conditionOpen: boolean;
  lastSeenAt: Date | null;
  occurrences: number;
  /**
   * One finding per observed fact (Task 9.12): the Razorpay reconciliation writes
   * rzp:<source>:<type>:<reason>:<paymentId>:<what Razorpay showed>. Re-runs and overlapping
   * windows hit the unique index instead of writing (and alerting) again; a different observation
   * of the same payment is a new key, so a new finding. null for every other writer.
   */
  dedupeKey: string | null;
  resolvedAt: Date | null;
  resolvedBy: Types.ObjectId | null;
}

export type ReconciliationFindingModel = Model<TReconciliationFinding>;
