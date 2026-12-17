import { model, Schema } from 'mongoose';
import { CONSENT_TYPE } from './consent.constants';
import { TUserConsent, UserConsentModel } from './consent.interface';

// Append-only history of the consents a user gave. The latest row of a type is the user's
// current consent; nothing is ever updated or deleted (no soft delete either).
const userConsentSchema = new Schema<TUserConsent>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: Object.values(CONSENT_TYPE), required: true },
    version: { type: String, required: true, trim: true, maxlength: 32 },
    acceptedAt: { type: Date, required: true },
    recordedAt: { type: Date, required: true, default: Date.now },
    ipAddress: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: true },
);
userConsentSchema.index({ userId: 1, type: 1, recordedAt: -1 });

const refuse = function (next: (err?: Error) => void) {
  next(new Error('UserConsent is append-only'));
};
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete'] as const) {
  userConsentSchema.pre(op, refuse);
}

export const UserConsent = model<TUserConsent, UserConsentModel>('UserConsent', userConsentSchema);
