// Phase 9 Task 9.4: POST /device-tokens. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { DeviceToken } from './deviceToken.model';

describe('Phase 9: POST /device-tokens', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const post = (auth: Record<string, string> | undefined, body: object) => {
    const req = request(app).post('/api/v1/device-tokens');
    if (auth) req.set(auth);
    return req.send(body);
  };

  const validBody = (overrides: Partial<{
    token: string;
    platform: string;
    notificationsPermitted: boolean;
    batteryOptimised: boolean;
    userId: string;
  }> = {}) => ({
    token: 'fcm-token-alpha-1',
    platform: 'android',
    notificationsPermitted: true,
    batteryOptimised: false,
    ...overrides,
  });

  it('rejects unauthenticated requests', async () => {
    const res = await post(undefined, validBody());
    expect(res.status).toBe(401);
    expect(await DeviceToken.countDocuments({})).toBe(0);
  });

  it('registers a device token for the authenticated user', async () => {
    const { user, auth } = await makePatient(0);
    const before = Date.now();
    const res = await post(auth, validBody({ token: 'fcm-new-1' }));
    const after = Date.now();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      platform: 'android',
      notificationsPermitted: true,
      batteryOptimised: false,
    });
    expect(res.body.data.id).toMatch(/^[a-f0-9]{24}$/);
    expect(res.body.data.token).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('fcm-new-1');
    expect(new Date(res.body.data.lastSeenAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(res.body.data.lastSeenAt).getTime()).toBeLessThanOrEqual(after);

    const row = (await DeviceToken.findById(res.body.data.id).lean())!;
    expect(String(row.userId)).toBe(String(user._id));
    expect(row.token).toBe('fcm-new-1');
    expect(row.platform).toBe('android');
  });

  it('re-registering the same token updates permitted fields and lastSeenAt', async () => {
    const { user, auth } = await makePatient(0);
    const first = await post(auth, validBody({ token: 'fcm-update-1', notificationsPermitted: true, batteryOptimised: false }));
    expect(first.status).toBe(200);
    const firstSeen = new Date(first.body.data.lastSeenAt).getTime();

    await new Promise((r) => setTimeout(r, 20));

    const second = await post(
      auth,
      validBody({
        token: 'fcm-update-1',
        platform: 'ios',
        notificationsPermitted: false,
        batteryOptimised: true,
      }),
    );
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({
      id: first.body.data.id,
      platform: 'ios',
      notificationsPermitted: false,
      batteryOptimised: true,
    });
    expect(second.body.data.token).toBeUndefined();
    expect(new Date(second.body.data.lastSeenAt).getTime()).toBeGreaterThan(firstSeen);

    expect(await DeviceToken.countDocuments({ token: 'fcm-update-1' })).toBe(1);
    const row = (await DeviceToken.findOne({ token: 'fcm-update-1' }).lean())!;
    expect(String(row.userId)).toBe(String(user._id));
    expect(row.notificationsPermitted).toBe(false);
    expect(row.batteryOptimised).toBe(true);
    expect(row.platform).toBe('ios');
  });

  it('reassigns a token from a previous owner to the authenticated user', async () => {
    const a = await makePatient(0);
    const b = await makeDoctor({ online: false });

    expect((await post(a.auth, validBody({ token: 'fcm-reassign-1' }))).status).toBe(200);
    expect(await DeviceToken.countDocuments({ token: 'fcm-reassign-1' })).toBe(1);
    expect(String((await DeviceToken.findOne({ token: 'fcm-reassign-1' }).lean())!.userId)).toBe(
      String(a.user._id),
    );

    const res = await post(b.auth, validBody({ token: 'fcm-reassign-1', platform: 'ios' }));
    expect(res.status).toBe(200);
    expect(await DeviceToken.countDocuments({ token: 'fcm-reassign-1' })).toBe(1);

    const row = (await DeviceToken.findOne({ token: 'fcm-reassign-1' }).lean())!;
    expect(String(row.userId)).toBe(String(b.user._id));
    expect(row.platform).toBe('ios');

    // Previous owner no longer receives pushes on this token (same lookup as call/outbox).
    const aTokens = (await DeviceToken.find({ userId: a.user._id }).select('token').lean()).map(
      (t) => t.token,
    );
    const bTokens = (await DeviceToken.find({ userId: b.user._id }).select('token').lean()).map(
      (t) => t.token,
    );
    expect(aTokens).not.toContain('fcm-reassign-1');
    expect(bTokens).toContain('fcm-reassign-1');
  });

  it('rejects invalid platform, empty token, and malformed payload', async () => {
    const { auth } = await makePatient(0);

    expect((await post(auth, validBody({ platform: 'web' }))).status).toBe(400);
    expect((await post(auth, validBody({ token: '' }))).status).toBe(400);
    expect((await post(auth, validBody({ token: '   ' }))).status).toBe(400);
    expect(
      (await post(auth, {
        token: 'fcm-bad',
        platform: 'android',
        notificationsPermitted: 'yes',
        batteryOptimised: false,
      })).status,
    ).toBe(400);
    expect(
      (await post(auth, {
        token: 'fcm-bad',
        platform: 'android',
        // missing batteryOptimised
        notificationsPermitted: true,
      })).status,
    ).toBe(400);
    expect(await DeviceToken.countDocuments({})).toBe(0);
  });

  it('rejects client-supplied userId (strict body; actor from auth only)', async () => {
    const a = await makePatient(0);
    const b = await makePatient(0);

    const res = await post(
      a.auth,
      validBody({ token: 'fcm-hijack-1', userId: String(b.user._id) }),
    );
    expect(res.status).toBe(400);
    expect(await DeviceToken.countDocuments({})).toBe(0);

    // Without userId, binds to A only.
    expect((await post(a.auth, validBody({ token: 'fcm-hijack-1' }))).status).toBe(200);
    const row = (await DeviceToken.findOne({ token: 'fcm-hijack-1' }).lean())!;
    expect(String(row.userId)).toBe(String(a.user._id));
    expect(String(row.userId)).not.toBe(String(b.user._id));
  });

  it('concurrent registration of the same token creates exactly one document', async () => {
    const { user, auth } = await makePatient(0);
    const body = validBody({ token: 'fcm-race-1' });

    const results = await Promise.all([post(auth, body), post(auth, body), post(auth, body)]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await DeviceToken.countDocuments({ token: 'fcm-race-1' })).toBe(1);
    expect(String((await DeviceToken.findOne({ token: 'fcm-race-1' }).lean())!.userId)).toBe(
      String(user._id),
    );
  });

  it('preserves call/outbox token lookup; notificationsPermitted false does not delete', async () => {
    const { user, auth } = await makeDoctor({ online: false });

    expect(
      (
        await post(
          auth,
          validBody({
            token: 'fcm-consumer-1',
            notificationsPermitted: false,
            batteryOptimised: true,
          }),
        )
      ).status,
    ).toBe(200);

    // Exact consumer pattern from call.service / outbox.handlers — no permitted filter.
    const tokens = (await DeviceToken.find({ userId: user._id }).select('token').lean()).map(
      (t) => t.token,
    );
    expect(tokens).toEqual(['fcm-consumer-1']);
    expect(await DeviceToken.countDocuments({ token: 'fcm-consumer-1' })).toBe(1);
  });
});
