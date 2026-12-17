import { z } from 'zod';
import {
  CALL_PHOTO_DOCTOR_ACCESS,
  CALL_PHOTO_HARD_MAX_BYTES,
  CALL_PHOTO_MAX_PER_CALL_CEILING,
  PAISE_PER_RUPEE,
  RECORDING_CONSENT_VERSION_REGEX,
} from './platformSetting.constants';

const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Time must be HH:mm (24-hour)' });

const pct = z
  .number({ invalid_type_error: 'commissionPct must be a number' })
  .min(0)
  .max(100);

const positiveIntMinutes = z
  .number({ invalid_type_error: 'Must be a number' })
  .int({ message: 'Must be a whole number of minutes' })
  .min(1);

const positiveInt = z
  .number({ invalid_type_error: 'Must be a number' })
  .int({ message: 'Must be a whole number' })
  .min(1)
  .max(1_000_000);

const safePaise = z
  .number({ invalid_type_error: 'Must be a number of paise' })
  .int({ message: 'Must be a whole number of paise' })
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const wholeRupeePaise = z
  .number({ invalid_type_error: 'Must be a number of paise' })
  .int({ message: 'Must be a whole number of paise' })
  .min(PAISE_PER_RUPEE)
  .max(Number.MAX_SAFE_INTEGER)
  .refine((v) => v % PAISE_PER_RUPEE === 0, {
    message: 'Must be a whole number of rupees, in paise',
  });

/**
 * Admin-writable PlatformSetting fields.
 * Client (2026-11-16): commission, min wallet, day/night windows, and urgent rates are editable.
 * Client (2026-12-15): recoveryPeriodDays (90 by default) and the retainer thresholds are editable.
 * Client (2026-12-17): the call photo settings are editable (defaults pending confirmation).
 * Still blocked: roundingMode (decision 6 fixes round-up), recordingRetentionYears (retention
 * policy is fixed at 3 years by the client; not an admin knob).
 */
const updateBody = z
  .object({
    commissionPct: pct.optional(),
    dayStartTime: hhmm.optional(),
    nightStartTime: hhmm.optional(),
    minWalletPaise: safePaise.optional(),
    urgentCallDayRatePaise: safePaise.optional(),
    urgentCallNightRatePaise: safePaise.optional(),
    prescriptionWindowMinutes: positiveIntMinutes.optional(),
    reminderMinutes: positiveIntMinutes.optional(),
    minWithdrawalPaise: safePaise.optional(),
    minTopupPaise: wholeRupeePaise.optional(),
    maxTopupPaise: wholeRupeePaise.optional(),
    recoveryPeriodDays: positiveInt.optional(),
    retainerCallMinutesThreshold: positiveInt.optional(),
    retainerOnlineHoursThreshold: positiveInt.optional(),
    retainerInactivityAlertDays: positiveInt.optional(),
    callPhotoMaxBytes: z.number().int().min(100 * 1024).max(CALL_PHOTO_HARD_MAX_BYTES).optional(),
    callPhotoMaxPerCall: z.number().int().min(1).max(CALL_PHOTO_MAX_PER_CALL_CEILING).optional(),
    callPhotoAllowPdf: z.boolean().optional(),
    callPhotoPdfMaxBytes: z.number().int().min(100 * 1024).max(CALL_PHOTO_HARD_MAX_BYTES).optional(),
    callPhotoDoctorAccess: z.enum(Object.values(CALL_PHOTO_DOCTOR_ACCESS) as [string, ...string[]]).optional(),
    photoRetentionYears: z.number().int().min(1).max(10).optional(),
    recordingConsentVersion: z.string().trim().regex(RECORDING_CONSENT_VERSION_REGEX).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one writable settings field',
  });

const isoDate = z.coerce.date({ invalid_type_error: 'Invalid date' });

const historyQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict()
  .refine((q) => !(q.from && q.to) || q.from.getTime() <= q.to.getTime(), {
    message: 'from must be before or equal to to',
    path: ['from'],
  });

export const platformSettingBodies = { updateBody, historyQuery };

export const platformSettingValidation = {
  getSchema: z.object({}),
  updateSchema: z.object({ body: updateBody }),
  historySchema: z.object({ query: historyQuery }),
};

export const PLATFORM_SETTING_WRITABLE_FIELDS = [
  'commissionPct',
  'dayStartTime',
  'nightStartTime',
  'minWalletPaise',
  'urgentCallDayRatePaise',
  'urgentCallNightRatePaise',
  'prescriptionWindowMinutes',
  'reminderMinutes',
  'minWithdrawalPaise',
  'minTopupPaise',
  'maxTopupPaise',
  'recoveryPeriodDays',
  'retainerCallMinutesThreshold',
  'retainerOnlineHoursThreshold',
  'retainerInactivityAlertDays',
  'callPhotoMaxBytes',
  'callPhotoMaxPerCall',
  'callPhotoAllowPdf',
  'callPhotoPdfMaxBytes',
  'callPhotoDoctorAccess',
  'photoRetentionYears',
  'recordingConsentVersion',
] as const;

export type PlatformSettingWritableField = (typeof PLATFORM_SETTING_WRITABLE_FIELDS)[number];
