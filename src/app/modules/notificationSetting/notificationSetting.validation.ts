import { z } from 'zod';
import { NOTIFICATION_SETTING_KEYS } from './notificationSetting.constants';

const typeToggle = z.boolean({
  invalid_type_error: 'Each notification preference must be true or false',
});

// Partial update: only known notification-type keys; at least one required.
// userId and any other fields are rejected via .strict().
const updateBody = z
  .object(
    Object.fromEntries(NOTIFICATION_SETTING_KEYS.map((key) => [key, typeToggle.optional()])) as Record<
      (typeof NOTIFICATION_SETTING_KEYS)[number],
      z.ZodOptional<z.ZodBoolean>
    >,
  )
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one notification preference to update',
  });

export const notificationSettingBodies = { updateBody };

export const notificationSettingValidation = {
  // Outer object is not .strict(): validateRequest always supplies query/params/files/cookies.
  getSchema: z.object({}),
  updateSchema: z.object({ body: updateBody }),
};
