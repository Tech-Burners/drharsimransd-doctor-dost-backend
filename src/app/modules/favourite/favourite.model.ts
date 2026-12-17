import { model, Schema, Types } from 'mongoose';

// A patient's favourite doctor (decision 50). One row per pair; removing a favourite deletes
// the row (a preference, not a record: no soft delete). The row outlives a suspension: the
// doctor is only hidden from the list while suspended and comes back when unsuspended.
export interface TPatientFavourite {
  patientId: Types.ObjectId;
  doctorId: Types.ObjectId;
  createdAt?: Date;
}

const patientFavouriteSchema = new Schema<TPatientFavourite>(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, strict: true },
);
patientFavouriteSchema.index({ patientId: 1, doctorId: 1 }, { unique: true });
patientFavouriteSchema.index({ patientId: 1, createdAt: -1 });

export const PatientFavourite = model<TPatientFavourite>('PatientFavourite', patientFavouriteSchema);
