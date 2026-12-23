
import { model, Schema } from 'mongoose';
import {
  TWithdrawalRequest,
  WithdrawalRequestModel,
} from './withdrawalRequest.interface';
import {
  WITHDRAWAL_DESTINATION_TYPE,
  WITHDRAWAL_REQUEST_STATUS,
} from './withdrawalRequest.constants';

const withdrawalRequestSchema = new Schema<
  TWithdrawalRequest,
  WithdrawalRequestModel
>(
  {
    doctorId: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Withdrawal amount must be a safe integer in paise',
      },
    },
    destinationType: {
      type: String,
      enum: Object.values(WITHDRAWAL_DESTINATION_TYPE),
      required: true,
    },
    destinationSnapshot: {
      type: Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(WITHDRAWAL_REQUEST_STATUS),
      default: WITHDRAWAL_REQUEST_STATUS.PENDING,
      required: true,
    },
    referenceNo: {
      type: String,
      trim: true,
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: null,
    },
    decidedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    decidedAt: {
      type: Date,
      default: null,
    },
    requestedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    // Saved inside the request's own transaction, so the outcome of a key survives a crash and
    // the 24 h expiry of its IdempotencyKey record (requireIdempotency recover).
    idempotencyKey: { type: String },
    requestHash: { type: String },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
    },
  },
);

// Retrieve a doctor's withdrawal history.
withdrawalRequestSchema.index({ doctorId: 1, requestedAt: -1 });

// One request per doctor and Idempotency-Key. Partial: requests made before the key was stored
// have none and are not indexed. Ensured at API startup (server.ts).
withdrawalRequestSchema.index(
  { doctorId: 1, idempotencyKey: 1 },
  { unique: true, name: 'doctor_idempotency_key', partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

// Retrieve requests by status for admin review.
withdrawalRequestSchema.index({ status: 1, requestedAt: 1 });

export const WithdrawalRequest = model<
  TWithdrawalRequest,
  WithdrawalRequestModel
>('WithdrawalRequest', withdrawalRequestSchema);
