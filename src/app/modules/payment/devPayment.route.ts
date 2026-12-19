import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { ok, registerRoute } from '../../../shared/openapi';
import { devPaymentBodies, devPaymentValidation } from './devPayment.validation';
import { devPaymentController } from './devPayment.controller';

const { orderParams, simulateBody } = devPaymentBodies;


// Mounted at /dev/payments. DEVELOPMENT ONLY (PAYMENT_PROVIDER=simulated; 404 otherwise).
export const devPaymentRoutes = Router();
devPaymentRoutes.post(
  '/:orderId/simulate',
  authenticate,
  requireRole(USER_ROLE.PATIENT),
  validateRequest(devPaymentValidation.simulateSchema),
  devPaymentController.simulate,
);

registerRoute({
  method: 'post',
  path: '/dev/payments/{orderId}/simulate',
  tags: ['wallet'],
  summary:
    'DEVELOPMENT ONLY (PAYMENT_PROVIDER=simulated; refused in production, 404 with Razorpay). The patient finishes their own simulated top-up order (orderId = paymentOrderId from POST /wallet/orders). "success" runs the same crediting code as a verified Razorpay payment.captured webhook (ledger credit, wallet cache, order paid, idempotency); repeating it is a duplicate, credited once. "failed" runs the payment.failed handling (order marked failed, no money). No amount is accepted',
  security: [{ bearerAuth: [] }],
  request: {
    params: orderParams,
    body: { required: true, content: { 'application/json': { schema: simulateBody } } },
  },
  responses: {
    200: ok(
      'Processed',
      z.object({
        outcome: z.enum(['credited', 'duplicate', 'ignored', 'rejected', 'marked_failed']),
        paymentOrderId: z.string(),
        status: z.enum(['created', 'paid', 'failed', 'cancelled']),
        amountPaise: z.number().int(),
        razorpayPaymentId: z.string().nullable(),
        walletBalancePaise: z.number().int(),
      }),
    ),
    400: { description: 'Invalid order id or outcome' },
    403: { description: 'Not a patient' },
    404: { description: 'Not your order, or the provider is not simulated' },
    409: { description: 'The order was created with Razorpay' },
  },
});
