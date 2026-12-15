import { z } from 'zod';
import { GENDER, USER_ROLE } from './user.constants';
import { DOCTOR_SPECIALTY } from '../doctor/doctor.constants';
import { TDoctorSpecialty } from '../doctor/doctor.interface';
import { PHONE_REGEX } from '../auth/auth.constants';

const userValidationSchema = z.object({
  body: z.object({
    name: z
      .string()
      .min(1, { message: 'Full name is required' })
      .optional(),
    email: z.string().email({ message: 'Invalid email format' }),
    password: z
      .string()
      .min(6, { message: 'Password must be at least 6 characters long' }),
    role: z.enum([USER_ROLE.PATIENT, USER_ROLE.DOCTOR], {
      message: 'Role must be either patient or doctor',
    }),
  }),
});

const completePatientProfileBody = z.object({
    name: z.string().trim().min(1, { message: 'Name is required' }),
    gender: z.enum([GENDER.MALE, GENDER.FEMALE, GENDER.OTHER], {
      message: 'Gender must be male, female or other',
    }),
    dateOfBirth: z.coerce
      .date({ message: 'Invalid date of birth' })
      .max(new Date(), { message: 'Date of birth cannot be in the future' }),
});
const completePatientProfileSchema = z.object({ body: completePatientProfileBody });

const completeDoctorProfileBody = z.object({
    name: z.string().trim().min(1, { message: 'Name is required' }),
    about: z.string().trim().min(1, { message: 'About is required' }),
    qualification: z
      .string()
      .trim()
      .min(1, { message: 'Qualification is required' }),
    speciality: z.enum(
      Object.values(DOCTOR_SPECIALTY) as [
        TDoctorSpecialty,
        ...TDoctorSpecialty[],
      ],
      { message: 'Invalid speciality' },
    ),
    // Optional: a doctor may add and verify the phone later through /auth/phone/send-otp
    // + /auth/phone/verify. A changed number is stored unverified.
    phone: z
      .string()
      .trim()
      .regex(PHONE_REGEX, { message: 'Phone must include the country code, e.g. +919876543210' })
      .optional(),
    registrationNumber: z
      .string()
      .trim()
      .min(1, { message: 'Registration number is required' }),
    medicalCouncil: z
      .string()
      .trim()
      .min(1, { message: 'Medical council is required' }),
    yearOfExperience: z.coerce
      .number()
      .int({ message: 'Year of experience must be a whole number' })
      .min(0, { message: 'Year of experience cannot be negative' }),
    // Integer paise. Optional; refused for a retainer doctor whose rates the admin sets
    // (decision 43) unless unchanged. PUT /doctor/rates is the dedicated, audited endpoint.
    dayRate: z.coerce
      .number()
      .int({ message: 'Day rate must be a whole number' })
      .min(0, { message: 'Day rate cannot be negative' })
      .optional(),
    nightRate: z.coerce
      .number()
      .int({ message: 'Night rate must be a whole number' })
      .min(0, { message: 'Night rate cannot be negative' })
      .optional(),
});
const completeDoctorProfileSchema = z.object({ body: completeDoctorProfileBody });

// PATCH /users/update-my-profile. Not strict: the service drops protected fields itself.
const updateMyProfileBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  // Not format-checked here (patients may store any number). A changed number is stored
  // unverified; a doctor's must match the country-code format to receive the OTP.
  phone: z.string().trim().max(20).optional(),
  gender: z.enum([GENDER.MALE, GENDER.FEMALE, GENDER.OTHER]).optional(),
  dateOfBirth: z.coerce.date().max(new Date(), { message: 'Date of birth cannot be in the future' }).optional(),
});
const updateMyProfileSchema = z.object({ body: updateMyProfileBody });

export const userValidation = {
  userValidationSchema,
  completePatientProfileSchema,
  completeDoctorProfileSchema,
  updateMyProfileSchema,
};

export const userBodies = {
  completePatientProfileBody,
  completeDoctorProfileBody,
  updateMyProfileBody,
};
