import { z } from 'zod';
import { WITHDRAWAL_DESTINATION_TYPE, WITHDRAWAL_REQUEST_STATUS } from './withdrawalRequest.constants';

const objectId = z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid id' });

// The doctor chooses how much (within what the SERVER computes as withdrawable) and, optionally, bank or
// UPI. The doctor, the balance and the earnings that fund the request are never taken from the body.
const requestBody = z.object({
  amountPaise: z
    .number({ required_error: 'amountPaise is required', invalid_type_error: 'amountPaise must be a number' })
    .int({ message: 'amountPaise must be a whole number of paise' })
    .positive({ message: 'amountPaise must be positive' })
    .max(Number.MAX_SAFE_INTEGER),
  destinationType: z.enum([WITHDRAWAL_DESTINATION_TYPE.BANK, WITHDRAWAL_DESTINATION_TYPE.UPI]).optional(),
});

const decideBody = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('paid'),
    referenceNo: z.string({ required_error: 'referenceNo is required to record a payment' }).trim().min(3).max(100),
  }),
  z.object({
    decision: z.literal('rejected'),
    reason: z.string({ required_error: 'reason is required to reject' }).trim().min(3).max(500),
  }),
]);

const idParams = z.object({ id: objectId });

const earningsQuery = z.object({
  status: z.enum(['held', 'released', 'forfeited', 'withdrawn', 'reversed']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

// GET /doctor/withdrawals: paged like /doctor/earnings.
const mineQuery = z.object({
  status: z.enum(Object.values(WITHDRAWAL_REQUEST_STATUS) as [string, ...string[]]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

const adminListQuery = z
  .object({
    status: z.enum(Object.values(WITHDRAWAL_REQUEST_STATUS) as [string, ...string[]]).optional(),
    doctorId: z.string().regex(/^[a-f0-9]{24}$/i, { message: 'Invalid doctor id' }).optional(),
    // Window on requestedAt (ISO dates, inclusive).
    from: z.coerce.date({ invalid_type_error: 'Invalid date' }).optional(),
    to: z.coerce.date({ invalid_type_error: 'Invalid date' }).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine((q) => !(q.from && q.to) || q.from.getTime() <= q.to.getTime(), {
    message: 'from must be before or equal to to',
    path: ['from'],
  });

export const withdrawalBodies = { requestBody, decideBody, idParams, earningsQuery, mineQuery, adminListQuery };

export const withdrawalValidation = {
  requestSchema: z.object({ body: requestBody }),
  decideSchema: z.object({ params: idParams, body: decideBody }),
  earningsSchema: z.object({ query: earningsQuery }),
  mineSchema: z.object({ query: mineQuery }),
  adminListSchema: z.object({ query: adminListQuery }),
};

export type WithdrawalRequestInput = z.output<typeof requestBody>;
export type WithdrawalDecisionInput = z.output<typeof decideBody>;
