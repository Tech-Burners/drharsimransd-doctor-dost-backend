import { z } from 'zod';

// No amount: the refund is the charge the ledger recorded for the call.
const refundBody = z.object({
  callId: z.string({ required_error: 'callId is required' }).regex(/^[a-f0-9]{24}$/, { message: 'Invalid callId' }),
  reason: z.string({ required_error: 'reason is required' }).trim().min(3).max(200),
  note: z.string().trim().max(1000).optional(),
});

export const refundBodies = { refundBody };

export const refundValidation = {
  refundSchema: z.object({ body: refundBody }),
};
