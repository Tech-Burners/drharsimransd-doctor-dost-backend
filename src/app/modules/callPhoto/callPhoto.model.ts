// No soft delete: a photo is hard-deleted (object and document) by the retention job, the
// unattached-upload cleanup and a DPDP erasure, because keeping it would defeat all three.
// CallPhotoAccessLog is an append-only audit collection.
import { model, Schema } from 'mongoose';
import { CallPhotoAccessLogModel, CallPhotoModel, TCallPhoto, TCallPhotoAccessLog } from './callPhoto.interface';
import { CALL_PHOTO_ATTACHED_DURING, CALL_PHOTO_KIND } from './callPhoto.constants';
import { RECORDING_ACCESS_REASON } from '../recordingAccessLog/recordingAccessLog.constants';

const callPhotoSchema = new Schema<TCallPhoto>(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    callId: { type: Schema.Types.ObjectId, ref: 'Call', default: null },
    kind: { type: String, enum: Object.values(CALL_PHOTO_KIND), required: true },
    contentType: { type: String, required: true },
    sourceType: { type: String, required: true },
    objectKey: { type: String, required: true },
    thumbnailKey: { type: String, default: null },
    sizeBytes: { type: Number, required: true, min: 1 },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    attachedAt: { type: Date, default: null },
    attachedDuring: { type: String, enum: [...Object.values(CALL_PHOTO_ATTACHED_DURING), null], default: null },
  },
  { timestamps: true, strict: true },
);

callPhotoSchema.index({ callId: 1, attachedAt: 1 });
callPhotoSchema.index({ patientId: 1, callId: 1 });
// The cleanup jobs: unattached uploads by age, attached photos by attach date.
callPhotoSchema.index({ callId: 1, createdAt: 1 });
callPhotoSchema.index({ attachedAt: 1 });

export const CallPhoto = model<TCallPhoto, CallPhotoModel>('CallPhoto', callPhotoSchema);

const callPhotoAccessLogSchema = new Schema<TCallPhotoAccessLog>(
  {
    callId: { type: Schema.Types.ObjectId, ref: 'Call', required: true },
    accessedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    accessedAs: { type: String, enum: ['admin'], required: true },
    reason: { type: String, enum: Object.values(RECORDING_ACCESS_REASON), required: true },
    reasonNote: { type: String, default: '' },
    photoIds: { type: [Schema.Types.ObjectId], default: [] },
    ipAddress: { type: String, default: '' },
    userAgent: { type: String, default: '' },
    accessedAt: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: true },
);
callPhotoAccessLogSchema.index({ callId: 1, createdAt: -1 });
callPhotoAccessLogSchema.index({ accessedBy: 1, createdAt: -1 });

// Append-only: an audit row is never changed or removed.
const refuse = function (next: (err?: Error) => void) {
  next(new Error('CallPhotoAccessLog is append-only'));
};
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
  callPhotoAccessLogSchema.pre(op, refuse);
}

export const CallPhotoAccessLog = model<TCallPhotoAccessLog, CallPhotoAccessLogModel>('CallPhotoAccessLog', callPhotoAccessLogSchema);
