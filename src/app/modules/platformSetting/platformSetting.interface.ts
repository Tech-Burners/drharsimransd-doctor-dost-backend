import { Model } from 'mongoose';

import { TRoundingMode } from './platformSetting.constants';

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
  // OPEN (client): restart counters on each new retainer period. Default false (cumulative).
  retainerCountersResetOnModeSwitch: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export type PlatformSettingModel = Model<TPlatformSetting>;