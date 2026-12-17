import { Model, Types } from 'mongoose';
import { TConsentType } from './consent.constants';

export interface TUserConsent {
  userId: Types.ObjectId;
  type: TConsentType;
  /** The consent text version the user accepted, as published in /config/public. */
  version: string;
  /** When the user accepted, as the app reported it (the tap can precede the request). */
  acceptedAt: Date;
  /** When the server stored it. Ordering and the current consent go by this. */
  recordedAt: Date;
  ipAddress: string;
  userAgent: string;
  createdAt?: Date;
}

export type UserConsentModel = Model<TUserConsent>;
