// What POST /calls needs before it can work, reported by NAME only (never a value), for the
// startup log. Both 503 "Calling is not configured" causes are covered:
//   - call.service.ts loadSettings: no PlatformSetting document (create it with `npm run seed`)
//   - shared/agora.ts mintRtcToken: AGORA_APP_ID or AGORA_APP_CERTIFICATE empty
// The rest do not block starting a call but break it later, so they are reported as warnings.
import config from '../../config';
import { PlatformSetting } from '../platformSetting/platformSetting.model';

export interface CallingReadiness {
  configured: boolean;
  /** Missing pieces that make POST /calls answer 503. */
  missing: string[];
  /** Missing pieces that let a call start but break it later. */
  warnings: string[];
}

export const checkCallingReadiness = async (): Promise<CallingReadiness> => {
  const missing: string[] = [];
  const warnings: string[] = [];
  if (!(await PlatformSetting.exists({}))) missing.push('PlatformSetting document (run `npm run seed`)');
  if (!config.agora.appId) missing.push('AGORA_APP_ID');
  if (!config.agora.appCertificate) missing.push('AGORA_APP_CERTIFICATE');
  if (!config.agora.webhookSecret) warnings.push('AGORA_WEBHOOK_SECRET (call-end webhooks are rejected, so calls never finalize)');
  if (!config.agora.customerId) warnings.push('AGORA_CUSTOMER_ID (low-balance cut-off cannot remove users from the channel)');
  if (!config.agora.customerSecret) warnings.push('AGORA_CUSTOMER_SECRET (low-balance cut-off cannot remove users from the channel)');
  return { configured: missing.length === 0, missing, warnings };
};
