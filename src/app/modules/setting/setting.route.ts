import { Router } from 'express';
import { settingsController } from './setting.controller';
import auth from '../../middleware/auth';
import { USER_ROLE } from '../user/user.constants';
import validateRequest from '../../middleware/validateRequest';
import { settingValidation } from './setting.validation';
import { z } from 'zod';
import { ok, registerRoute } from '../../../shared/openapi';

export const settingsRoutes = Router();

settingsRoutes
  .get('/privacy', settingsController.getPrivacyPolicy)
  .get('/termAndConditions', settingsController.getTermConditions)
  .get('/cookiesPolicy', settingsController.getCookiesPolicy)
  .get(
    '/:key',
    validateRequest(settingValidation.getByKeySchema),
    settingsController.getDynamicDocuments,
  )
  .put(
    '/',
    auth(USER_ROLE.ADMIN),
    validateRequest(settingValidation.updateSettingsSchema),
    settingsController.updateSettingsByKey,
  );

// ---- OpenAPI -----------------------------------------------------------------------
const settingKey = z.enum(['privacyPolicy', 'cookiesPolicy', 'termsAndConditions']);
const SettingDocumentSchema = z
  .object({
    _id: z.string(),
    key: settingKey,
    content: z.string().openapi({ description: 'The document body as stored by the admin (HTML or text)' }),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .openapi('SettingDocument');

const publicDoc = (path: string, what: string) =>
  registerRoute({
    method: 'get',
    path,
    tags: ['settings'],
    summary: `No authentication. The ${what}, or null if the admin has not published it`,
    responses: { 200: ok(`The ${what}`, SettingDocumentSchema.nullable()) },
  });
publicDoc('/settings/privacy', 'privacy policy');
publicDoc('/settings/termAndConditions', 'terms and conditions');
publicDoc('/settings/cookiesPolicy', 'cookies policy');

registerRoute({
  method: 'get',
  path: '/settings/{key}',
  tags: ['settings'],
  summary: 'No authentication. One static document by key, or null if not published',
  request: { params: z.object({ key: settingKey }) },
  responses: {
    200: ok('The document', SettingDocumentSchema.nullable()),
    400: { description: 'Unknown key' },
  },
});

registerRoute({
  method: 'put',
  path: '/settings',
  tags: ['settings'],
  summary: 'Admin only. Create or replace a static document by key',
  security: [{ bearerAuth: [] }],
  request: {
    body: { required: true, content: { 'application/json': { schema: settingValidation.updateSettingsSchema.shape.body } } },
  },
  responses: {
    200: ok('The saved document', SettingDocumentSchema),
    400: { description: 'Validation error' },
    401: { description: 'Not authenticated' },
    403: { description: 'Not an admin' },
  },
});
