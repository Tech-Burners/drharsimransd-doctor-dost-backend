import { z } from 'zod';
import { doctorBodies } from '../doctor/doctor.validation';
import {
  VERIFICATION_REJECTION_REASON,
  VERIFICATION_STATUS,
} from './doctorVerification.constants';

// Submit has no client-supplied fields. Doctor id and certificate come from the server.
// Unknown keys (including doctorId) are rejected.
const submitBody = z.object({}).strict();

const adminListQuery = z
  .object({
    status: z
      .enum(Object.values(VERIFICATION_STATUS) as [string, ...string[]])
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });
const idParams = z.object({ id: objectId }).strict();

const rejectionReasonEnum = z.enum(
  Object.values(VERIFICATION_REJECTION_REASON) as [string, ...string[]],
  { message: 'Invalid rejection reason' },
);

const decideBody = z.discriminatedUnion('decision', [
  z
    .object({
      decision: z.literal('approve'),
      // Optional edited rates. With a pending rate request they replace its values; without
      // one they are set directly. Omitted: the pending request is approved as submitted.
      rates: doctorBodies.ratesBody.optional(),
    })
    .strict(),
  z
    .object({
      decision: z.literal('reject'),
      rejectionReason: rejectionReasonEnum,
      rejectionNote: z
        .string({ required_error: 'rejectionNote is required' })
        .trim()
        .min(3, { message: 'rejectionNote must be at least 3 characters' })
        .max(1000),
      resubmissionAllowed: z.boolean({
        required_error: 'resubmissionAllowed is required',
        invalid_type_error: 'resubmissionAllowed must be true or false',
      }),
    })
    .strict(),
]);

export type VerificationDecideInput = z.infer<typeof decideBody>;

export const doctorVerificationBodies = { submitBody, adminListQuery, idParams, decideBody };

export const doctorVerificationValidation = {
  submitSchema: z.object({ body: submitBody }),
  adminListSchema: z.object({ query: adminListQuery }),
  decideSchema: z.object({ params: idParams, body: decideBody }),
};
