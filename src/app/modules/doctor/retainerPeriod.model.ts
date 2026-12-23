// Settled retainer periods (client, 2026-12-15). A retainer doctor is paid OUTSIDE the app; when
// the admin pays them, POST /admin/doctors/:id/retainer-periods/settle records that payment and
// closes the current period with a snapshot of its call and online time. The live counters on
// Doctor.retainerUsage then restart at zero for the next period.
//
// amountPaidPaise is a RECORD of an off-app payment typed by the admin. It never moves money in
// the app and nothing computes from it (CLAUDE.md hard rule 1 is about amounts the server uses).
//
// Append-only audit record: no soft delete, no update path, no delete path.
import { model, Model, Schema, Types } from 'mongoose';

export interface TRetainerPeriod {
  doctorId: Types.ObjectId;
  periodStartedAt: Date;
  periodEndedAt: Date;
  /** Talk time of the period's finalized retainer calls (free short calls included). */
  callSeconds: number;
  /** Heartbeat-based online time inside [periodStartedAt, periodEndedAt). */
  onlineSeconds: number;
  amountPaidPaise: number;
  paidAt: Date;
  note: string | null;
  /** Threshold notice sent during this period, if any. */
  thresholdNotifiedAt: Date | null;
  settledBy: Types.ObjectId;
  /** The Idempotency-Key that settled it (absent on periods settled before it was stored). */
  idempotencyKey?: string;
  /** Hash of that request (requireIdempotency hashRequest): a retry must match it. */
  requestHash?: string;
  createdAt?: Date;
}

const wholeNonNegative = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isSafeInteger, message: 'Must be a whole number' },
};

const schema = new Schema<TRetainerPeriod, Model<TRetainerPeriod>>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    periodStartedAt: { type: Date, required: true },
    periodEndedAt: { type: Date, required: true },
    callSeconds: wholeNonNegative,
    onlineSeconds: wholeNonNegative,
    amountPaidPaise: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'Amount must be a whole number of paise' },
    },
    paidAt: { type: Date, required: true },
    note: { type: String, default: null, trim: true, maxlength: 1000 },
    thresholdNotifiedAt: { type: Date, default: null },
    settledBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    // Saved inside the settle transaction, so the outcome of a key survives a crash and the 24 h
    // expiry of its IdempotencyKey record (requireIdempotency recover).
    idempotencyKey: { type: String },
    requestHash: { type: String },
  },
  { strict: true, timestamps: { createdAt: true, updatedAt: false } },
);

// One settlement per period start: two concurrent settles of the same period cannot both commit.
schema.index({ doctorId: 1, periodStartedAt: 1 }, { unique: true });
schema.index({ doctorId: 1, periodEndedAt: -1 });
// One settlement per doctor and Idempotency-Key. Partial: periods settled before the key was
// stored have none and are not indexed. Ensured at API startup (server.ts).
schema.index(
  { doctorId: 1, idempotencyKey: 1 },
  { unique: true, name: 'doctor_idempotency_key', partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

const blockOp = (op: string) =>
  function (next: (err?: Error) => void) {
    next(new Error('RetainerPeriod is append-only: ' + op + ' is not allowed'));
  };
schema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne'], blockOp('update'));
schema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], blockOp('delete'));
schema.pre('save', function (next) {
  if (!this.isNew) return next(new Error('RetainerPeriod is append-only'));
  next();
});

export const RetainerPeriod = model<TRetainerPeriod, Model<TRetainerPeriod>>('RetainerPeriod', schema);
