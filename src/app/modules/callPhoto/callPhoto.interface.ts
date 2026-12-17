import { Model, Types } from 'mongoose';
import { TCallPhotoAttachedDuring, TCallPhotoKind } from './callPhoto.constants';
import { TRecordingAccessReason } from '../recordingAccessLog/recordingAccessLog.interface';

export interface TCallPhoto {
  patientId: Types.ObjectId;
  /** null until the patient attaches it to a call. Unattached uploads are deleted after 24h. */
  callId: Types.ObjectId | null;
  kind: TCallPhotoKind;
  /** What is stored: image/jpeg for every image (re-encoded, metadata stripped), or application/pdf. */
  contentType: string;
  /** What the bytes were when uploaded (image/heic, image/png, ...). */
  sourceType: string;
  objectKey: string;
  thumbnailKey: string | null;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  attachedAt: Date | null;
  attachedDuring: TCallPhotoAttachedDuring | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type CallPhotoModel = Model<TCallPhoto>;

/** Append-only. One row per admin read of a call's photos (like RecordingAccessLog). */
export interface TCallPhotoAccessLog {
  callId: Types.ObjectId;
  accessedBy: Types.ObjectId;
  accessedAs: 'admin';
  reason: TRecordingAccessReason;
  reasonNote: string;
  photoIds: Types.ObjectId[];
  ipAddress: string;
  userAgent: string;
  accessedAt: Date;
  createdAt?: Date;
}
export type CallPhotoAccessLogModel = Model<TCallPhotoAccessLog>;
