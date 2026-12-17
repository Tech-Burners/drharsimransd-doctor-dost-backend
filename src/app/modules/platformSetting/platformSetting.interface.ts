import { Model } from 'mongoose';

import { TCallPhotoDoctorAccess, TRoundingMode } from './platformSetting.constants';

export interface TPlatformSetting {
  commissionPct: number;

  dayStartTime: string;

  nightStartTime: string;

  minWalletPaise: number;

  urgentCallDayRatePaise: number;
  urgentCallNightRatePaise: number;

  roundingMode: TRoundingMode;
  prescriptionWindowMinutes: number;
  reminderMinutes: number;
  recordingRetentionYears: number;

  minWithdrawalPaise: number;

  minTopupPaise: number;
  maxTopupPaise: number;
  // default 90 (client decision); null disables write-offs
  recoveryPeriodDays: number | null;

  // Retainer doctors: admin is notified once when either threshold is crossed.
  retainerCallMinutesThreshold: number;
  retainerOnlineHoursThreshold: number;
  // Retainer doctor offline this many days -> admins notified once per inactivity stretch.
  retainerInactivityAlertDays: number;

  // Call photos (client 2026-12-17), admin-editable defaults.
  callPhotoMaxBytes: number;
  callPhotoMaxPerCall: number;
  callPhotoAllowPdf: boolean;
  callPhotoPdfMaxBytes: number;
  callPhotoDoctorAccess: TCallPhotoDoctorAccess;
  photoRetentionYears: number;
  recordingConsentVersion: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export type PlatformSettingModel = Model<TPlatformSetting>;