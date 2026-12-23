// Task 9.12: one row per IST day the Razorpay reconciliation has touched. A day is reconciled
// (completedAt) only when BOTH sources were fetched completely: payments and settlement recon.
// Each source is stamped separately, so a later run redoes only the source that failed.
// skippedAt marks a missed day beyond the catch-up cap (one warning names the range).
// Bookkeeping only, never money. No soft delete.
import { model, Schema } from 'mongoose';

export interface TRazorpayReconDay {
  /** IST calendar day, yyyy-MM-dd. */
  day: string;
  paymentsDoneAt: Date | null;
  settlementsDoneAt: Date | null;
  completedAt: Date | null;
  skippedAt: Date | null;
  attempts: number;
  lastRunAt: Date | null;
  /** The last failure, as a short message without secrets. */
  lastError: string | null;
  /** Counts from the last successful pass of each source. */
  stats: Record<string, unknown>;
}

const razorpayReconDaySchema = new Schema<TRazorpayReconDay>(
  {
    day: { type: String, required: true, unique: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    paymentsDoneAt: { type: Date, default: null },
    settlementsDoneAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    skippedAt: { type: Date, default: null },
    attempts: { type: Number, default: 0, min: 0 },
    lastRunAt: { type: Date, default: null },
    lastError: { type: String, default: null },
    stats: { type: Schema.Types.Mixed, default: {} },
  },
  { strict: true, timestamps: true, minimize: false },
);

export const RazorpayReconDay = model<TRazorpayReconDay>('RazorpayReconDay', razorpayReconDaySchema);
