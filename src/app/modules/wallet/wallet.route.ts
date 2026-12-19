import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { requireIdempotency } from '../../middleware/requireIdempotency';
import { USER_ROLE } from '../user/user.constants';
import { ok, PageMetaSchema, registerRoute } from '../../../shared/openapi';
import { walletBodies, walletValidation } from './wallet.validation';
import { walletController } from './wallet.controller';

export const walletRoutes = Router();

// authenticate -> requireRole -> validation -> idempotency -> controller.
// Ownership: the service only ever reads and writes the token subject's own wallet.
walletRoutes
  .get('/', authenticate, requireRole(USER_ROLE.PATIENT), validateRequest(walletValidation.listSchema), walletController.getWallet)
  .post(
    '/orders',
    authenticate,
    requireRole(USER_ROLE.PATIENT),
    validateRequest(walletValidation.createOrderSchema),
    requireIdempotency(),
    walletController.createOrder,
  );

const bearer = [{ bearerAuth: [] }];
const paise = z.number().int().openapi({ description: 'Integer paise' });

const WalletViewSchema = z
  .object({
    balancePaise: paise.openapi({ description: 'Derived from the ledger' }),
    topupLimits: z.object({ minPaise: paise, maxPaise: paise }),
    ledger: z.array(
      z.object({
        _id: z.string(),
        type: z.string(),
        direction: z.enum(['credit', 'debit']),
        amountPaise: paise,
        balanceAfterPaise: paise,
        referenceType: z.string().nullable().optional(),
        referenceId: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        createdAt: z.string().datetime(),
      }),
    ),
  })
  .openapi('WalletView');

registerRoute({
  method: 'get',
  path: '/wallet',
  tags: ['wallet'],
  summary: 'Patient only. Ledger-derived balance (integer paise), the top-up limits (custom whole-rupee amount between minTopupPaise and maxTopupPaise, decision 22), and a page of ledger entries',
  security: bearer,
  request: { query: walletBodies.listQuery },
  responses: {
    200: ok('Balance, top-up limits and a page of the ledger (pagination in meta)', WalletViewSchema, PageMetaSchema),
    401: { description: 'Not authenticated' },
    403: { description: 'Not a patient' },
  },
});

registerRoute({
  method: 'post',
  path: '/wallet/orders',
  tags: ['wallet'],
  summary:
    'Patient only. Create a Razorpay order for a custom top-up amount in whole rupees (amountRupees), checked on the server against minTopupPaise / maxTopupPaise (decision 22). Requires an Idempotency-Key header. The wallet is credited only by the verified Razorpay webhook',
  security: bearer,
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().min(1).max(255) }),
    body: { required: true, content: { 'application/json': { schema: walletBodies.createOrderBody } } },
  },
  responses: {
    201: ok(
      'Order created',
      z.object({
        paymentOrderId: z.string(),
        razorpayOrderId: z.string(),
        amountPaise: paise,
        currency: z.string(),
        provider: z.enum(['razorpay', 'simulated']).openapi({
          description: 'simulated (development only): no checkout; finish it with POST /dev/payments/{paymentOrderId}/simulate',
        }),
        razorpayKeyId: z.string().nullable().openapi({ description: 'Public key for the checkout SDK; null for a simulated order' }),
      }),
    ),
    400: { description: 'Amount not a whole number of rupees, outside the limits, or missing Idempotency-Key' },
    409: { description: 'Idempotency-Key reused with a different body, or still in flight' },
    502: { description: 'Payment provider failed' },
    503: { description: 'Top-ups not configured' },
  },
});
