
import { model, Schema } from 'mongoose';
import {
  TPlatformSetting,
  PlatformSettingModel,
} from './platformSetting.interface';
import {
  DAY_START_DEFAULT,
  NIGHT_START_DEFAULT,
  PAISE_PER_RUPEE,
  ROUNDING_MODE,
  TOPUP_DEFAULT_MAX_PAISE,
  RECOVERY_PERIOD_DEFAULT_DAYS,
  TOPUP_DEFAULT_MIN_PAISE,
  URGENT_CALL_DAY_RATE_DEFAULT_PAISE,
  URGENT_CALL_NIGHT_RATE_DEFAULT_PAISE,
  RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
  RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
  RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
  CALL_PHOTO_ALLOW_PDF_DEFAULT,
  RECORDING_CONSENT_VERSION_DEFAULT,
  RECORDING_CONSENT_VERSION_REGEX,
  CALL_PHOTO_DOCTOR_ACCESS,
  CALL_PHOTO_DOCTOR_ACCESS_DEFAULT,
  CALL_PHOTO_HARD_MAX_BYTES,
  CALL_PHOTO_MAX_BYTES_DEFAULT,
  CALL_PHOTO_PDF_MAX_BYTES_DEFAULT,
  CALL_PHOTO_MAX_PER_CALL_CEILING,
  CALL_PHOTO_MAX_PER_CALL_DEFAULT,
  PHOTO_RETENTION_YEARS_DEFAULT,
} from './platformSetting.constants';

const platformSettingSchema = new Schema<TPlatformSetting>(
  {
    commissionPct: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 20,
    },

    dayStartTime: {
      type: String,
      required: true,
      default: DAY_START_DEFAULT,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },


    nightStartTime: {
      type: String,
      required: true,
      default: NIGHT_START_DEFAULT,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },

    minWalletPaise: {
      type: Number,
      required: true,
      min: 0,
      default: 10000,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Minimum wallet balance must be a safe integer',
      },
    },

    urgentCallDayRatePaise: {
      type: Number,
      required: true,
      min: 0,
      default: URGENT_CALL_DAY_RATE_DEFAULT_PAISE,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Urgent day rate must be a safe integer',
      },
    },

    urgentCallNightRatePaise: {
      type: Number,
      required: true,
      min: 0,
      default: URGENT_CALL_NIGHT_RATE_DEFAULT_PAISE,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Urgent night rate must be a safe integer',
      },
    },

    roundingMode: {
      type: String,
      enum: Object.values(ROUNDING_MODE),
      default: ROUNDING_MODE.UP,
      required: true,
    },

    prescriptionWindowMinutes: {
      type: Number,
      required: true,
      min: 1,
      default: 120,
    },

    reminderMinutes: {
      type: Number,
      required: true,
      min: 1,
      default: 60,
    },

    recordingRetentionYears: {
      type: Number,
      required: true,
      min: 1,
      default: 3,
    },

    minWithdrawalPaise: {
      type: Number,
      required: true,
      min: 0,
      default: 10000,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Minimum withdrawal amount must be a safe integer',
      },
    },

    // Wallet top-up limits, per transaction, in paise. Whole rupees only: both must be a
    // multiple of 100. Enforced by the server on every order, whatever the app validates.
    minTopupPaise: {
      type: Number,
      required: true,
      default: TOPUP_DEFAULT_MIN_PAISE,
      min: PAISE_PER_RUPEE,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v % PAISE_PER_RUPEE === 0,
        message: 'Minimum top-up must be a whole number of rupees, in paise',
      },
    },
    maxTopupPaise: {
      type: Number,
      required: true,
      default: TOPUP_DEFAULT_MAX_PAISE,
      min: PAISE_PER_RUPEE,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v % PAISE_PER_RUPEE === 0,
        message: 'Maximum top-up must be a whole number of rupees, in paise',
      },
    },

    // Days after a reversal before an admin may write off what is still outstanding.
    // Client decision 90 days (RECOVERY_PERIOD_DEFAULT_DAYS), admin-editable. Set to null to
    // refuse write-offs.
    recoveryPeriodDays: {
      type: Number,
      default: RECOVERY_PERIOD_DEFAULT_DAYS,
      min: 1,
      validate: {
        validator: (v: number | null) => v === null || Number.isInteger(v),
        message: 'Recovery period must be a whole number of days',
      },
    },

    // Retainer doctors (client meeting 2026-12-15): notify the admin once when a retainer
    // doctor reaches either threshold.
    retainerCallMinutesThreshold: {
      type: Number,
      required: true,
      min: 1,
      default: RETAINER_CALL_MINUTES_THRESHOLD_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of minutes' },
    },
    retainerOnlineHoursThreshold: {
      type: Number,
      required: true,
      min: 1,
      default: RETAINER_ONLINE_HOURS_THRESHOLD_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of hours' },
    },
    // A retainer doctor with no online session for this many days is reported to the admins
    // once per inactivity stretch (counters are never reset automatically).
    retainerInactivityAlertDays: {
      type: Number,
      required: true,
      min: 1,
      default: RETAINER_INACTIVITY_ALERT_DAYS_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of days' },
    },
    // Call photos (client 2026-12-17). Defaults pending client confirmation; admin-editable.
    callPhotoMaxBytes: {
      type: Number,
      required: true,
      min: 100 * 1024,
      max: CALL_PHOTO_HARD_MAX_BYTES,
      default: CALL_PHOTO_MAX_BYTES_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of bytes' },
    },
    callPhotoMaxPerCall: {
      type: Number,
      required: true,
      min: 1,
      max: CALL_PHOTO_MAX_PER_CALL_CEILING,
      default: CALL_PHOTO_MAX_PER_CALL_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number' },
    },
    callPhotoAllowPdf: {
      type: Boolean,
      required: true,
      default: CALL_PHOTO_ALLOW_PDF_DEFAULT,
    },
    callPhotoPdfMaxBytes: {
      type: Number,
      required: true,
      min: 100 * 1024,
      max: CALL_PHOTO_HARD_MAX_BYTES,
      default: CALL_PHOTO_PDF_MAX_BYTES_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of bytes' },
    },
    callPhotoDoctorAccess: {
      type: String,
      enum: Object.values(CALL_PHOTO_DOCTOR_ACCESS),
      required: true,
      default: CALL_PHOTO_DOCTOR_ACCESS_DEFAULT,
    },
    photoRetentionYears: {
      type: Number,
      required: true,
      min: 1,
      max: 10,
      default: PHOTO_RETENTION_YEARS_DEFAULT,
      validate: { validator: Number.isSafeInteger, message: 'Must be a whole number of years' },
    },
    recordingConsentVersion: {
      type: String,
      required: true,
      trim: true,
      match: RECORDING_CONSENT_VERSION_REGEX,
      default: RECORDING_CONSENT_VERSION_DEFAULT,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
    },
  },
);

// The smallest top-up cannot exceed the largest.
platformSettingSchema.pre('validate', function (next) {
  if (this.minTopupPaise > this.maxTopupPaise) {
    this.invalidate('minTopupPaise', 'minTopupPaise must not exceed maxTopupPaise');
  }
  next();
});

// The day and night windows must start at different times.
platformSettingSchema.pre('validate', function (next) {
  if (this.dayStartTime === this.nightStartTime) {
    this.invalidate(
      'nightStartTime',
      'nightStartTime must be different from dayStartTime',
    );
  }
  next();
});

// Only one platform settings document may exist.
platformSettingSchema.pre('save', async function (next) {
  const another = await (this.constructor as typeof PlatformSetting).exists({
    _id: { $ne: this._id },
  });

  if (another) {
    return next(new Error('PlatformSetting already exists'));
  }
  next();
});

export const PlatformSetting = model<
  TPlatformSetting,
  PlatformSettingModel
>('PlatformSetting', platformSettingSchema);
