import { z } from 'zod';
import { PAISE_PER_RUPEE } from './platformSetting.constants';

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
 * Still blocked (open product): recoveryPeriodDays, roundingMode, recordingRetentionYears.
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
] as const;

export type PlatformSettingWritableField = (typeof PLATFORM_SETTING_WRITABLE_FIELDS)[number];
