import { z } from 'zod';
import { doctorBodies } from '../doctor/doctor.validation';
import { RATE_REQUEST_STATUS, TRateRequestStatus } from './rateRequest.constants';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

// Doctor proposes a complete day + night pair, integer paise. Unknown keys rejected.
const submitBody = doctorBodies.ratesBody;

// Admin approval: as requested (empty body), or with edited values (both, never one).
const approveBody = z
  .object({
    consultationRateDayPaise: doctorBodies.ratesBody.shape.consultationRateDayPaise.optional(),
    consultationRateNightPaise: doctorBodies.ratesBody.shape.consultationRateNightPaise.optional(),
  })
  .strict()
  .refine(
    (b) => (b.consultationRateDayPaise === undefined) === (b.consultationRateNightPaise === undefined),
    { message: 'Send both edited rates, or neither to approve the request as submitted' },
  );

const rejectBody = z
  .object({
    reason: z
      .string({ required_error: 'reason is required' })
      .trim()
      .min(3, { message: 'reason must be at least 3 characters' })
      .max(1000),
  })
  .strict();

const pageQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

const adminListQuery = pageQuery
  .extend({
    status: z
      .enum(Object.values(RATE_REQUEST_STATUS) as [TRateRequestStatus, ...TRateRequestStatus[]])
      .optional(),
    doctorId: objectId.optional(),
  })
  .strict();

const idParams = z.object({ id: objectId }).strict();

export type ApproveRateRequestInput = z.infer<typeof approveBody>;

export const rateRequestBodies = { submitBody, approveBody, rejectBody, pageQuery, adminListQuery, idParams };

export const rateRequestValidation = {
  submitSchema: z.object({ body: submitBody }),
  ownListSchema: z.object({ query: pageQuery }),
  adminListSchema: z.object({ query: adminListQuery }),
  approveSchema: z.object({ params: idParams, body: approveBody }),
  rejectSchema: z.object({ params: idParams, body: rejectBody }),
};
