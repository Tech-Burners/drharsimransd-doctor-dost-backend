import { z } from 'zod';
import { DEVICE_PLATFORM } from './deviceToken.constants';
import { TDevicePlatform } from './deviceToken.interface';

const platformEnum = z.enum(
  Object.values(DEVICE_PLATFORM) as [TDevicePlatform, ...TDevicePlatform[]],
  { message: 'platform must be android or ios' },
);

// FCM registration tokens are opaque strings. Reject empty / whitespace-only; cap length.
// userId (and any other owner field) is intentionally absent — actor comes from the token.
const registerBody = z
  .object({
    token: z
      .string({ required_error: 'token is required', invalid_type_error: 'token must be a string' })
      .trim()
      .min(1, { message: 'token is required' })
      .max(4096, { message: 'token is too long' }),
    platform: platformEnum,
    notificationsPermitted: z.boolean({
      required_error: 'notificationsPermitted is required',
      invalid_type_error: 'notificationsPermitted must be true or false',
    }),
    batteryOptimised: z.boolean({
      required_error: 'batteryOptimised is required',
      invalid_type_error: 'batteryOptimised must be true or false',
    }),
  })
  .strict();

export const deviceTokenBodies = { registerBody };

export const deviceTokenValidation = {
  // Outer object is not .strict(): validateRequest always supplies query/params/files/cookies.
  registerSchema: z.object({ body: registerBody }),
};
