import { Model, model, Schema, Types } from 'mongoose';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';
import { TRecordingAccessReason } from '../recordingAccessLog/recordingAccessLog.interface';

/**
 * One row per admin read of a prescription (medical data). Written BEFORE the content is returned:
 * no log, no access. Same reasons as recordings and call photos. Append-only, no soft delete.
 */
export interface TPrescriptionAccessLog {
  callId: Types.ObjectId;
  prescriptionId: Types.ObjectId;
  accessedBy: Types.ObjectId;
  accessedAs: 'admin';
  reason: TRecordingAccessReason;
  reasonNote: string;
  ipAddress: string;
  userAgent: string;
  accessedAt: Date;
  createdAt?: Date;
}
export type PrescriptionAccessLogModel = Model<TPrescriptionAccessLog>;

const prescriptionAccessLogSchema = new Schema<TPrescriptionAccessLog>(
  {
    callId: { type: Schema.Types.ObjectId, ref: 'Call', required: true },
    prescriptionId: { type: Schema.Types.ObjectId, ref: 'Prescription', required: true },
    accessedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    accessedAs: { type: String, enum: ['admin'], required: true },
    reason: { type: String, enum: Object.values(RECORDING_ACCESS_REASON), required: true },
    reasonNote: { type: String, default: '' },
    ipAddress: { type: String, default: '' },
    userAgent: { type: String, default: '' },
    accessedAt: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: true },
);
prescriptionAccessLogSchema.index({ callId: 1, createdAt: -1 });
prescriptionAccessLogSchema.index({ accessedBy: 1, createdAt: -1 });

// Append-only: an audit row is never changed or removed.
const refuse = function (next: (err?: Error) => void) {
  next(new Error('PrescriptionAccessLog is append-only'));
};
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
  prescriptionAccessLogSchema.pre(op, refuse);
}

export const PrescriptionAccessLog = model<TPrescriptionAccessLog, PrescriptionAccessLogModel>(
  'PrescriptionAccessLog',
  prescriptionAccessLogSchema,
);
