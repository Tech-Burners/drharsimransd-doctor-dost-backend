import { z } from 'zod';

const orderParams = z.object({ orderId: z.string().regex(/^[a-f0-9]{24}$/, { message: 'Invalid order id' }) });
// No amount: the credit is always the amount stored on the order.
const simulateBody = z.object({ outcome: z.enum(['success', 'failed']) }).strict();

export const devPaymentBodies = { orderParams, simulateBody };
export const devPaymentValidation = { simulateSchema: z.object({ params: orderParams, body: simulateBody }) };
