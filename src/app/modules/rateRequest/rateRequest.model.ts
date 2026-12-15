// A doctor's proposed consultation rates (client decision 2026-12-15: the admin controls every
// doctor's rates; doctors propose, an admin approves as-is or with edited values, or rejects).
// An audit record: no soft delete, never deleted. At most ONE pending request per doctor
// (partial unique index); a new request supersedes the pending one.
import { model, Schema, Types } from 'mongoose';
import {
  RATE_REQUEST_DECIDED_VIA,
  RATE_REQUEST_STATUS,
  TRateRequestDecidedVia,
  TRateRequestStatus,
} from './rateRequest.constants';

export interface TRateRequest {
  doctorId: Types.ObjectId;
  requestedDayPaise: number;
  requestedNightPaise: number;
  // The doctor's rates when the request was made, for the admin to compare (null = none yet).
  previousDayPaise: number | null;
  previousNightPaise: number | null;
  status: TRateRequestStatus;
  // What the admin approved (equal to the requested values unless edited).
  approvedDayPaise: number | null;
  approvedNightPaise: number | null;
  decidedVia: TRateRequestDecidedVia | null;
  decidedBy: Types.ObjectId | null;
  decidedAt: Date | null;
  rejectionReason: string | null;
  supersededBy: Types.ObjectId | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const paise = (required: boolean) => ({
  type: Number,
  required,
  default: required ? undefined : null,
  min: 1,
  validate: {
    validator: (v: number | null) => v == null || Number.isSafeInteger(v),
    message: 'Rate must be a whole number of paise',
  },
});

const rateRequestSchema = new Schema<TRateRequest>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    requestedDayPaise: paise(true),
    requestedNightPaise: paise(true),
    previousDayPaise: paise(false),
    previousNightPaise: paise(false),
    status: {
      type: String,
      enum: Object.values(RATE_REQUEST_STATUS),
      default: RATE_REQUEST_STATUS.PENDING,
      required: true,
    },
    approvedDayPaise: paise(false),
    approvedNightPaise: paise(false),
    decidedVia: { type: String, enum: [...Object.values(RATE_REQUEST_DECIDED_VIA), null], default: null },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: null, trim: true, maxlength: 1000 },
    supersededBy: { type: Schema.Types.ObjectId, ref: 'RateRequest', default: null },
  },
  { timestamps: true, strict: true },
);

// One pending request per doctor. A concurrent second submit fails with E11000 (mapped to 409).
rateRequestSchema.index(
  { doctorId: 1 },
  { unique: true, name: 'one_pending_per_doctor', partialFilterExpression: { status: RATE_REQUEST_STATUS.PENDING } },
);
rateRequestSchema.index({ doctorId: 1, createdAt: -1 });
rateRequestSchema.index({ status: 1, createdAt: -1 });

// An audit record is never deleted.
const blockDelete = function (next: (err?: Error) => void) {
  next(new Error('RateRequest is an audit record: delete is not allowed'));
};
rateRequestSchema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], blockDelete);

export const RateRequest = model<TRateRequest>('RateRequest', rateRequestSchema);
