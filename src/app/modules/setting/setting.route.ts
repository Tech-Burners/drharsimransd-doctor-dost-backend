import { Router } from 'express';
import { settingsController } from './setting.controller';
import auth from '../../middleware/auth';
import { USER_ROLE } from '../user/user.constants';
import validateRequest from '../../middleware/validateRequest';
import { settingValidation } from './setting.validation';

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
