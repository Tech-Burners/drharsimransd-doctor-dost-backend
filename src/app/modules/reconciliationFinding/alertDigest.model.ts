// One row per alert run that had something to send (Task 9.11): the history of digests, each
// with the findings it emailed and how the email went. A failed email keeps its findings
// unalerted; the next run sends them again in a NEW digest. No soft delete.
import { model, Model, Schema, Types } from 'mongoose';

export const ALERT_EMAIL_STATUS = {
  SENT: 'sent', // delivered to the SMTP provider
  LOGGED: 'logged', // log mode (dev / test): written to the log, not sent
  FAILED: 'failed', // provider error or not configured; findings stay unalerted
  NONE: 'none', // nothing new to email this run (in-app only)
} as const;

export type TAlertEmailStatus = (typeof ALERT_EMAIL_STATUS)[keyof typeof ALERT_EMAIL_STATUS];

export interface TAlertDigest {
  runAt: Date;
  /** Findings this digest emailed (or tried to). */
  findingIds: Types.ObjectId[];
  /** Findings this run notified in-app. */
  notifiedFindingIds: Types.ObjectId[];
  counts: { critical: number; warning: number };
  /** Unalerted findings beyond the per-digest cap, left for the next run. */
  deferred: number;
  recipients: string[];
  mode: string;
  subject: string | null;
  emailStatus: TAlertEmailStatus;
  emailError: string | null;
  createdAt?: Date;
}

const schema = new Schema<TAlertDigest, Model<TAlertDigest>>(
  {
    runAt: { type: Date, required: true },
    findingIds: { type: [Schema.Types.ObjectId], default: [] },
    notifiedFindingIds: { type: [Schema.Types.ObjectId], default: [] },
    counts: {
      critical: { type: Number, default: 0, min: 0 },
      warning: { type: Number, default: 0, min: 0 },
    },
    deferred: { type: Number, default: 0, min: 0 },
    recipients: { type: [String], default: [] },
    mode: { type: String, required: true },
    subject: { type: String, default: null },
    emailStatus: { type: String, enum: Object.values(ALERT_EMAIL_STATUS), required: true },
    emailError: { type: String, default: null },
  },
  { strict: true, timestamps: { createdAt: true, updatedAt: false } },
);

schema.index({ runAt: -1 });

export const AlertDigest = model<TAlertDigest, Model<TAlertDigest>>('AlertDigest', schema);
