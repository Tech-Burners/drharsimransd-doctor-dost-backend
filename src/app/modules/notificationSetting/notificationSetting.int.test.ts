// Phase 9 Task 9.3: GET/PUT /notifications/settings. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { NOTIFICATION_TYPE } from '../notification/notification.constants';
import { defaultNotificationSettings } from './notificationSetting.constants';
import { NotificationSetting } from './notificationSetting.model';

describe('Phase 9: GET/PUT /notifications/settings', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const get = (auth?: Record<string, string>) => {
    const req = request(app).get('/api/v1/notifications/settings');
    if (auth) req.set(auth);
    return req;
  };

  const put = (auth: Record<string, string> | undefined, body: object) => {
    const req = request(app).put('/api/v1/notifications/settings');
    if (auth) req.set(auth);
    return req.send(body);
  };

  const allTrue = defaultNotificationSettings();

  it('rejects unauthenticated GET and PUT', async () => {
    expect((await get()).status).toBe(401);
    expect((await put(undefined, { call: false })).status).toBe(401);
  });

  it('GET returns defaults when no settings document exists (does not create one)', async () => {
    const { user, auth } = await makePatient(0);
    const res = await get(auth);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ id: null, ...allTrue });
    expect(await NotificationSetting.countDocuments({ userId: user._id })).toBe(0);
  });

  it('GET returns the authenticated user\'s persisted settings', async () => {
    const { user, auth } = await makePatient(0);
    await NotificationSetting.create({
      userId: user._id,
      [NOTIFICATION_TYPE.CALL]: false,
      [NOTIFICATION_TYPE.PAYMENT]: false,
    });

    const res = await get(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toMatch(/^[a-f0-9]{24}$/);
    expect(res.body.data.call).toBe(false);
    expect(res.body.data.payment).toBe(false);
    expect(res.body.data.prescription).toBe(true);
    expect(res.body.data.system).toBe(true);
  });

  it('PUT creates settings when none exist (omitted keys default true)', async () => {
    const { user, auth } = await makePatient(0);
    const res = await put(auth, { call: false, payment: false });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      call: false,
      payment: false,
      prescription: true,
      withdrawal: true,
      verification: true,
      system: true,
      new_doctor_joined: true,
      new_patient_joined: true,
    });
    expect(res.body.data.id).toMatch(/^[a-f0-9]{24}$/);

    const row = (await NotificationSetting.findOne({ userId: user._id }).lean())!;
    expect(row.call).toBe(false);
    expect(row.payment).toBe(false);
    expect(row.prescription).toBe(true);
  });

  it('PUT updates existing settings', async () => {
    const { user, auth } = await makePatient(0);
    const created = await put(auth, { call: false });
    expect(created.status).toBe(200);

    const updated = await put(auth, { call: true, system: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.id).toBe(created.body.data.id);
    expect(updated.body.data.call).toBe(true);
    expect(updated.body.data.system).toBe(false);

    const row = (await NotificationSetting.findOne({ userId: user._id }).lean())!;
    expect(row.call).toBe(true);
    expect(row.system).toBe(false);
  });

  it('partial PUT preserves unrelated preferences', async () => {
    const { auth } = await makePatient(0);
    expect((await put(auth, { call: false, payment: false, prescription: false })).status).toBe(200);

    const res = await put(auth, { call: true });
    expect(res.status).toBe(200);
    expect(res.body.data.call).toBe(true);
    expect(res.body.data.payment).toBe(false);
    expect(res.body.data.prescription).toBe(false);
    expect(res.body.data.withdrawal).toBe(true);
  });

  it('rejects invalid types, non-booleans, empty body, unknown fields, and client userId', async () => {
    const { user, auth } = await makePatient(0);

    expect((await put(auth, { email: false })).status).toBe(400);
    expect((await put(auth, { call: 'no' })).status).toBe(400);
    expect((await put(auth, {})).status).toBe(400);
    expect((await put(auth, { call: false, extra: true })).status).toBe(400);
    expect((await put(auth, { call: false, userId: String(user._id) })).status).toBe(400);
    expect(await NotificationSetting.countDocuments({})).toBe(0);
  });

  it('one user cannot read or modify another user\'s settings', async () => {
    const a = await makePatient(0);
    const b = await makeDoctor({ online: false });

    expect((await put(a.auth, { call: false, payment: false })).status).toBe(200);

    const bGet = await get(b.auth);
    expect(bGet.status).toBe(200);
    expect(bGet.body.data.call).toBe(true);
    expect(bGet.body.data.payment).toBe(true);
    expect(bGet.body.data.id).toBeNull();

    expect((await put(b.auth, { system: false })).status).toBe(200);

    const aGet = await get(a.auth);
    expect(aGet.body.data.call).toBe(false);
    expect(aGet.body.data.payment).toBe(false);
    expect(aGet.body.data.system).toBe(true);

    expect(await NotificationSetting.countDocuments({ userId: a.user._id })).toBe(1);
    expect(await NotificationSetting.countDocuments({ userId: b.user._id })).toBe(1);
  });
});
