import { z } from 'zod';
import { DOCTOR_PAYOUT_MODE, DOCTOR_SPECIALTY } from './doctor.constants';
import { TDoctorPayoutMode, TDoctorSpecialty } from './doctor.interface';
import { personName } from '../../../shared/personName';

// Whole paise only. Floats, strings and scientific notation are rejected by z.number().int().
const ratePaise = z
  .number({
    required_error: 'Rate is required',
    invalid_type_error: 'Rate must be a number of paise',
  })
  .int({ message: 'Rate must be a whole number of paise' })
  .positive({ message: 'Rate must be a positive number of paise' })
  .max(Number.MAX_SAFE_INTEGER, { message: 'Rate is too large' });

// Both day and night are required on PUT so the doctor always leaves a complete pair.
// Unauthorized keys (commissionPercent, doctorId, …) fail via .strict().
const ratesBody = z
  .object({
    consultationRateDayPaise: ratePaise,
    consultationRateNightPaise: ratePaise,
  })
  .strict();

const specialtyEnum = z.enum(
  Object.values(DOCTOR_SPECIALTY) as [TDoctorSpecialty, ...TDoctorSpecialty[]],
  { message: 'Invalid specialty' },
);

const trimmed = (max: number) => z.string().trim().max(max);
const optionalNullableString = (max: number) =>
  z.union([trimmed(max).min(1), z.literal(''), z.null()]).optional();

// Doctor self-service profile. Partial update: at least one allowed field.
// Excluded (system / rates / media / sensitive): approvalStatus, ratings, commissionPercent,
// payoutMode, isOnline, lastOnlineAt, rates, certificatePath, signaturePath, pan, userId.
const profileBody = z
  .object({
    bio: trimmed(2000).optional(),
    qualification: trimmed(200).optional(),
    specialty: z.union([specialtyEnum, z.null()]).optional(),
    registrationNumber: trimmed(100).optional(),
    medicalCouncil: trimmed(200).optional(),
    experienceYears: z
      .number({ invalid_type_error: 'experienceYears must be a number' })
      .int({ message: 'experienceYears must be a whole number' })
      .min(0)
      .max(80)
      .optional(),
    languagesSpoken: z.array(trimmed(50).min(1)).max(20).optional(),
    conditionsTreated: z.array(trimmed(100).min(1)).max(50).optional(),
    isAvailableForUrgentCalls: z.boolean().optional(),
    preferredPayout: z.enum(['bank', 'upi']).nullable().optional(),
    bankAccountName: optionalNullableString(120),
    bankAccountNumber: optionalNullableString(40),
    bankName: optionalNullableString(120),
    bankIfsc: optionalNullableString(20),
    upiId: optionalNullableString(100),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one profile field to update',
  });

// Availability toggle. Only isOnline; Redis presence is set via presenceService in the service.
const availabilityBody = z
  .object({
    isOnline: z.boolean({
      required_error: 'isOnline is required',
      invalid_type_error: 'isOnline must be true or false',
    }),
  })
  .strict();

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

// Public list: approved doctors only (enforced in service). Query strings only; unknown keys rejected.
// `online` maps to Doctor.isOnline (Mongo presence cache). Sort is fixed: ratingAvg desc.
const listQuery = z
  .object({
    search: z.string().trim().min(1).max(60).optional(),
    specialty: specialtyEnum.optional(),
    online: z.enum(['true', 'false'], { message: 'online must be true or false' }).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

const idParams = z.object({ id: objectId }).strict();

const payoutModeEnum = z.enum(
  Object.values(DOCTOR_PAYOUT_MODE) as [TDoctorPayoutMode, ...TDoctorPayoutMode[]],
  { message: 'payoutMode must be commission or retainer' },
);

// Admin only. Path id is the Doctor document. Body has payoutMode only — no client userId/doctorId.
const payoutModeBody = z
  .object({
    payoutMode: payoutModeEnum,
  })
  .strict();

// Admin only. Turns public visibility of this doctor's reviews on or off.
const reviewsVisibilityBody = z
  .object({
    reviewsPublic: z.boolean({
      required_error: 'reviewsPublic is required',
      invalid_type_error: 'reviewsPublic must be true or false',
    }),
  })
  .strict();

// Admin only. Retainer usage list; retainer doctors by default.
const usageListQuery = z
  .object({
    payoutMode: z.enum(['retainer', 'commission', 'all']).default('retainer'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

// Admin only. Records an off-app payment to a retainer doctor and closes the current period.
// amountPaidPaise is a record of what was paid outside the app (integer paise); the server
// never moves money from it. paidAt may not be in the future (5 minutes of clock skew allowed).
const PAID_AT_SKEW_MS = 5 * 60 * 1000;
const settlePeriodBody = z
  .object({
    amountPaidPaise: z
      .number({ required_error: 'amountPaidPaise is required', invalid_type_error: 'amountPaidPaise must be a number of paise' })
      .int({ message: 'amountPaidPaise must be a whole number of paise' })
      .positive({ message: 'amountPaidPaise must be positive' })
      .max(Number.MAX_SAFE_INTEGER, { message: 'amountPaidPaise is too large' }),
    paidAt: z.coerce
      .date({ required_error: 'paidAt is required', invalid_type_error: 'paidAt must be a date' })
      .refine((d) => d.getTime() <= Date.now() + PAID_AT_SKEW_MS, { message: 'paidAt cannot be in the future' }),
    note: z.union([z.string().trim().min(1).max(1000), z.null()]).optional(),
    // Optional: the start of the period the admin is looking at (usage periodStartedAt). When it
    // is no longer the current period: 409 period_changed, nothing settled.
    periodStartedAt: z.coerce
      .date({ invalid_type_error: 'periodStartedAt must be a date' })
      .optional()
      .openapi({ description: 'periodStartedAt of the usage the admin is settling. Omitted: no check (older clients)' }),
  })
  .strict();

// Admin only. Suspension: a reason is required (shown to the doctor); unsuspend takes a note.
const suspendBody = z
  .object({ reason: z.string({ required_error: 'reason is required' }).trim().min(3).max(1000) })
  .strict();
const unsuspendBody = z.object({ note: z.string().trim().max(1000).optional() }).strict();
// Admin only. Reopen an approved doctor's verification; the reason is audited and shown to the doctor.
const reopenVerificationBody = z
  .object({ reason: z.string({ required_error: 'reason is required' }).trim().min(3).max(1000) })
  .strict();

// Admin only. Edit a doctor's verified identity; a reason is required (audited, shown to the doctor).
const identityBody = z
  .object({
    name: personName.optional(),
    registrationNumber: trimmed(100).min(1).optional(),
    medicalCouncil: trimmed(200).min(1).optional(),
    specialty: specialtyEnum.optional(),
    qualification: trimmed(200).min(1).optional(),
    reason: z.string({ required_error: 'reason is required' }).trim().min(3).max(1000),
  })
  .strict()
  .refine((b) => Object.keys(b).some((k) => k !== 'reason'), {
    message: 'Provide at least one of name, registrationNumber, medicalCouncil, specialty, qualification',
  });

const monthlyEarningsQuery = z
  .object({ months: z.coerce.number().int().min(1).max(24).default(12) })
  .strict();

const pageQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const doctorBodies = {
  ratesBody,
  profileBody,
  availabilityBody,
  listQuery,
  monthlyEarningsQuery,
  idParams,
  payoutModeBody,
  reviewsVisibilityBody,
  usageListQuery,
  settlePeriodBody,
  pageQuery,
  suspendBody,
  unsuspendBody,
  identityBody,
  reopenVerificationBody,
};

export const doctorValidation = {
  ratesSchema: z.object({ body: ratesBody }),
  profileSchema: z.object({ body: profileBody }),
  availabilitySchema: z.object({ body: availabilityBody }),
  listSchema: z.object({ query: listQuery }),
  monthlyEarningsSchema: z.object({ query: monthlyEarningsQuery }),
  idSchema: z.object({ params: idParams }),
  payoutModeSchema: z.object({ params: idParams, body: payoutModeBody }),
  reviewsVisibilitySchema: z.object({ params: idParams, body: reviewsVisibilityBody }),
  usageListSchema: z.object({ query: usageListQuery }),
  adminRatesSchema: z.object({ params: idParams, body: ratesBody }),
  settlePeriodSchema: z.object({ params: idParams, body: settlePeriodBody }),
  periodListSchema: z.object({ params: idParams, query: pageQuery }),
  suspendSchema: z.object({ params: idParams, body: suspendBody }),
  unsuspendSchema: z.object({ params: idParams, body: unsuspendBody }),
  identitySchema: z.object({ params: idParams, body: identityBody }),
  reopenVerificationSchema: z.object({ params: idParams, body: reopenVerificationBody }),
};
