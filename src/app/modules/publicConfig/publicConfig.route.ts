import { Request, Response, Router } from 'express';
import { z } from 'zod';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { ok, registerRoute } from '../../../shared/openapi';
import { publicConfigService } from './publicConfig.service';

export const publicConfigRoutes = Router();

// Public, no authentication. Read-only.
publicConfigRoutes.get(
  '/public',
  catchAsync(async (_req: Request, res: Response) => {
    const data = await publicConfigService.get();
    res.set('Cache-Control', 'public, max-age=60');
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Public configuration', data });
  }),
);

const hhmm = z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/).openapi({ example: '08:00' });
const paise = z.number().int().openapi({ description: 'Integer paise' });

export const PublicConfigSchema = z
  .object({
    timezone: z.literal('Asia/Kolkata'),
    currency: z.literal('INR'),
    rateWindows: z
      .object({ dayStartTime: hhmm, nightStartTime: hhmm })
      .openapi({ description: 'IST. Day is [dayStartTime, nightStartTime), night the rest. A call\'s rate is fixed by the window it starts in' }),
    minCallBalancePaise: paise.openapi({ description: 'Minimum wallet balance to start a call (the balance must also cover one minute)' }),
    wallet: z.object({
      minTopupPaise: paise,
      maxTopupPaise: paise,
      topupStepPaise: paise.openapi({ description: '100: top-ups are whole rupees' }),
    }),
    callPhotos: z
      .object({
        maxBytes: z.number().int().openapi({ description: 'Largest accepted upload, in bytes' }),
        maxPerCall: z.number().int().openapi({ description: 'Most photos one call can carry' }),
        acceptedTypes: z.array(z.string()).openapi({ description: 'image/jpeg, image/png, image/webp, image/heic, plus application/pdf when the admin allows it' }),
      })
      .openapi({ description: 'Patient photo sharing for calls (POST /calls/photos/uploads)' }),
  })
  .openapi('PublicConfig');

registerRoute({
  method: 'get',
  path: '/config/public',
  tags: ['config'],
  summary: 'No authentication. Day/night rate windows, minimum call balance, wallet top-up limits and call photo limits, from PlatformSetting',
  responses: {
    200: ok('Public configuration', PublicConfigSchema),
  },
});
