// INTEGRATION test (real database): the startup "is calling configured" check.
import config from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import { makeSettings } from '../../../test/helpers/callFixtures';
import { checkCallingReadiness } from './callReadiness';

describe('checkCallingReadiness', () => {
  useTestDb();
  const saved = { ...config.agora };
  afterEach(() => Object.assign(config.agora, saved));

  const setAgora = (v: string | undefined) =>
    Object.assign(config.agora, { appId: v, appCertificate: v, webhookSecret: v, customerId: v, customerSecret: v });

  it('names every missing piece, and never a value', async () => {
    setAgora(undefined);
    const r = await checkCallingReadiness();
    expect(r.configured).toBe(false);
    expect(r.missing).toEqual(['PlatformSetting document (run `npm run seed`)', 'AGORA_APP_ID', 'AGORA_APP_CERTIFICATE']);
    expect(r.warnings.map((w) => w.split(' ')[0])).toEqual(['AGORA_WEBHOOK_SECRET', 'AGORA_CUSTOMER_ID', 'AGORA_CUSTOMER_SECRET']);
  });

  it('is configured with the settings document and the Agora app id + certificate', async () => {
    await makeSettings();
    setAgora('secret-value-xyz');
    const r = await checkCallingReadiness();
    expect(r).toEqual({ configured: true, missing: [], warnings: [] });
    expect(JSON.stringify(r)).not.toContain('secret-value-xyz');
  });
});
