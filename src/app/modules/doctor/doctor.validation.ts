import { z } from 'zod';
import { DOCTOR_PAYOUT_MODE, DOCTOR_SPECIALTY } from './doctor.constants';
import { TDoctorPayoutMode, TDoctorSpecialty } from './doctor.interface';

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

export const doctorBodies = {
  ratesBody,
  profileBody,
  availabilityBody,
  listQuery,
  idParams,
  payoutModeBody,
  reviewsVisibilityBody,
  usageListQuery,
};

export const doctorValidation = {
  ratesSchema: z.object({ body: ratesBody }),
  profileSchema: z.object({ body: profileBody }),
  availabilitySchema: z.object({ body: availabilityBody }),
  listSchema: z.object({ query: listQuery }),
  idSchema: z.object({ params: idParams }),
  payoutModeSchema: z.object({ params: idParams, body: payoutModeBody }),
  reviewsVisibilitySchema: z.object({ params: idParams, body: reviewsVisibilityBody }),
  usageListSchema: z.object({ query: usageListQuery }),
};
