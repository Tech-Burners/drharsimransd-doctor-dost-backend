import { z } from 'zod';

const settingKey = z.enum(['privacyPolicy', 'cookiesPolicy', 'termsAndConditions']);

const updateSettingsSchema = z.object({
  body: z.object({
    key: settingKey,
    content: z.string({ required_error: 'Content is required' }).min(1),
  }),
});

const getByKeySchema = z.object({
  params: z.object({
    key: settingKey,
  }),
});

export const settingValidation = {
  updateSettingsSchema,
  getByKeySchema,
};
