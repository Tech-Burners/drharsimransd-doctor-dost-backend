import { Model, Types } from 'mongoose';

export type TVerificationStatus =
  | 'pending'
  | 'approved'
  | 'rejected';

export type TVerificationRejectionReason =
  | 'illegible_document'
  | 'details_mismatch'
  | 'invalid_registration'
  | 'expired_registration'
  | 'other';

export interface TVerificationReopen {
  reopenedAt: Date;
  reopenedBy: Types.ObjectId;
  reason: string;
  previous: {
    status: TVerificationStatus;
    reviewedAt: Date | null;
    reviewedBy: Types.ObjectId | null;
    rejectionReason: TVerificationRejectionReason | null;
    rejectionNote: string | null;
    resubmissionAllowed: boolean;
  };
}

export interface TDoctorVerification {
  doctorId: Types.ObjectId;

  certificatePath: string;

  submittedAt: Date;


  attemptNo: number;

  rejectionReason: TVerificationRejectionReason | null;
  rejectionNote: string | null;
  resubmissionAllowed: boolean;

  reviewedBy: Types.ObjectId | null;

  reviewedAt: Date | null;

  status: TVerificationStatus;

  // Set when an admin reopened an approved doctor's verification (POST
  // /admin/doctors/:id/reopen-verification): the attempt then reads rejected, and this keeps
  // the decision it had before.
  reopen?: TVerificationReopen | null;

  isDeleted: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export type DoctorVerificationModel =
  Model<TDoctorVerification>;