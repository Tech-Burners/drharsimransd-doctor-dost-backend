// Phase 9 Task 9.9 (partial): GET/PUT /admin/settings + history. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles,
  makeDoctor,
  makePatient,
  makeSettings,
  removeDoubles,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { SETTING_CHANGE_ENTITY_TYPE } from '../settingChangeLog/settingChangeLog.constants';
import { PlatformSetting } from './platformSetting.model';
import { Doctor } from '../doctor/doctor.model';

describe('Phase 9: admin PlatformSetting HTTP', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin',
      email: `ps-admin-${Math.random()}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const get = (auth?: Record<string, string>) => {
    const req = request(app).get('/api/v1/admin/settings');
    if (auth) req.set(auth);
    return req;
  };

  const put = (auth: Record<string, string> | undefined, body: object) => {
    const req = request(app).put('/api/v1/admin/settings');
    if (auth) req.set(auth);
    return req.send(body);
  };

  const history = (auth?: Record<string, string>, query: Record<string, string | number> = {}) => {
    const req = request(app).get('/api/v1/admin/settings/history').query(query);
    if (auth) req.set(auth);
    return req;
  };

  it('rejects unauthenticated and non-admin access', async () => {
    await makeSettings();
    const patient = await makePatient(0);
    const doctor = await makeDoctor({ online: false });
    expect((await get()).status).toBe(401);
    expect((await put(undefined, { commissionPct: 25 })).status).toBe(401);
    expect((await history()).status).toBe(401);
    expect((await get(patient.auth)).status).toBe(403);
    expect((await put(doctor.auth, { commissionPct: 25 })).status).toBe(403);
    expect((await history(patient.auth)).status).toBe(403);
  });

  it('admin can read the singleton; missing singleton is 503 without a write', async () => {
    const admin = await adminAuth();
    expect(await PlatformSetting.countDocuments({})).toBe(0);
    expect((await get(admin.auth)).status).toBe(503);
    expect(await PlatformSetting.countDocuments({})).toBe(0);

    await makeSettings();
    const res = await get(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      commissionPct: 20,
      dayStartTime: '08:00',
      nightStartTime: '20:00',
      minWalletPaise: 10000,
      roundingMode: 'up',
      recoveryPeriodDays: 90,
      retainerCallMinutesThreshold: 500,
      retainerOnlineHoursThreshold: 720,
      retainerInactivityAlertDays: 7,
      urgentCallDayRatePaise: 3500,
      urgentCallNightRatePaise: 5000,
      recordingRetentionYears: 3,
    });
    expect(res.body.data.id).toMatch(/^[a-f0-9]{24}$/);
  });

  it('updates approved writable fields partially and preserves omitted values', async () => {
    const admin = await adminAuth();
    await makeSettings();
    const before = (await PlatformSetting.findOne().lean())!;

    const res = await put(admin.auth, {
      commissionPct: 25,
      minWithdrawalPaise: 15000,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      commissionPct: 25,
      minWithdrawalPaise: 15000,
      nightStartTime: before.nightStartTime,
      minTopupPaise: before.minTopupPaise,
      dayStartTime: before.dayStartTime,
      urgentCallDayRatePaise: before.urgentCallDayRatePaise,
      recoveryPeriodDays: 90,
      roundingMode: 'up',
    });
  });

  it('admin can update rate windows, min wallet, and urgent rates', async () => {
    const admin = await adminAuth();
    await makeSettings();

    const res = await put(admin.auth, {
      dayStartTime: '07:30',
      nightStartTime: '21:00',
      minWalletPaise: 15000,
      urgentCallDayRatePaise: 4000,
      urgentCallNightRatePaise: 5500,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      dayStartTime: '07:30',
      nightStartTime: '21:00',
      minWalletPaise: 15000,
      urgentCallDayRatePaise: 4000,
      urgentCallNightRatePaise: 5500,
    });

    const logs = await SettingChangeLog.find({
      entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING,
    })
      .sort({ field: 1 })
      .lean();
    expect(logs.map((l) => l.field).sort()).toEqual([
      'dayStartTime',
      'minWalletPaise',
      'nightStartTime',
      'urgentCallDayRatePaise',
      'urgentCallNightRatePaise',
    ]);
  });

  it('rejects dayStartTime equal to nightStartTime', async () => {
    const admin = await adminAuth();
    await makeSettings();
    expect((await put(admin.auth, { dayStartTime: '20:00' })).status).toBe(400);
    expect((await PlatformSetting.findOne().lean())!.dayStartTime).toBe('08:00');
  });

  it('rejects invalid values, empty body, unknown fields, and client identifiers', async () => {
    const admin = await adminAuth();
    await makeSettings();

    expect((await put(admin.auth, {})).status).toBe(400);
    expect((await put(admin.auth, { commissionPct: -1 })).status).toBe(400);
    expect((await put(admin.auth, { nightStartTime: '25:00' })).status).toBe(400);
    expect((await put(admin.auth, { minTopupPaise: 1050 })).status).toBe(400); // not whole rupees
    expect((await put(admin.auth, { commissionPct: 21, extra: true })).status).toBe(400);
    expect((await put(admin.auth, { commissionPct: 21, userId: String(admin.user._id) })).status).toBe(
      400,
    );
  });

  it('admin can update recoveryPeriodDays and the retainer settings, each audited', async () => {
    const admin = await adminAuth();
    await makeSettings();
    const res = await put(admin.auth, {
      recoveryPeriodDays: 120,
      retainerCallMinutesThreshold: 600,
      retainerOnlineHoursThreshold: 800,
      retainerInactivityAlertDays: 14,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      recoveryPeriodDays: 120,
      retainerCallMinutesThreshold: 600,
      retainerOnlineHoursThreshold: 800,
      retainerInactivityAlertDays: 14,
    });
    const logs = await SettingChangeLog.find({ entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING }).lean();
    const byField = new Map(logs.map((l) => [l.field, l]));
    expect(byField.get('recoveryPeriodDays')).toMatchObject({ oldValue: 90, newValue: 120 });
    expect(byField.get('retainerCallMinutesThreshold')).toMatchObject({ oldValue: 500, newValue: 600 });
    expect(byField.get('retainerOnlineHoursThreshold')).toMatchObject({ oldValue: 720, newValue: 800 });
    expect(byField.get('retainerInactivityAlertDays')).toMatchObject({ oldValue: 7, newValue: 14 });

    for (const body of [
      { recoveryPeriodDays: 0 },
      { recoveryPeriodDays: 1.5 },
      { recoveryPeriodDays: null },
      { retainerCallMinutesThreshold: 0 },
      { retainerOnlineHoursThreshold: -1 },
      { retainerInactivityAlertDays: 0 },
      { retainerInactivityAlertDays: 2.5 },
      { retainerCountersResetOnModeSwitch: true },
    ]) {
      expect((await put(admin.auth, body)).status).toBe(400);
    }
  });

  it('rejects still-blocked and read-only fields on PUT', async () => {
    const admin = await adminAuth();
    await makeSettings();
    const blocked = [
      { roundingMode: 'down' },
      { recordingRetentionYears: 5 },
      { createdAt: new Date().toISOString() },
      { updatedAt: new Date().toISOString() },
    ];
    for (const body of blocked) {
      expect((await put(admin.auth, body)).status).toBe(400);
    }
    const row = (await PlatformSetting.findOne().lean())!;
    expect(row.dayStartTime).toBe('08:00');
    expect(row.urgentCallDayRatePaise).toBe(3500);
    expect(row.recoveryPeriodDays).toBe(90);
    expect(row.roundingMode).toBe('up');
    expect(row.recordingRetentionYears).toBe(3);
  });

  it('enforces maxTopupPaise >= minTopupPaise', async () => {
    const admin = await adminAuth();
    await makeSettings();
    expect(
      (await put(admin.auth, { minTopupPaise: 200000, maxTopupPaise: 10000 })).status,
    ).toBe(400);
    // Raising min above existing max without also raising max fails validate().
    expect((await put(admin.auth, { minTopupPaise: 6_000_000 })).status).toBe(400);
  });

  it('writes SettingChangeLog for real changes only; no-op creates none', async () => {
    const admin = await adminAuth();
    await makeSettings();

    await put(admin.auth, { commissionPct: 30, reminderMinutes: 45 });
    const logs = await SettingChangeLog.find({
      entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING,
    })
      .sort({ field: 1 })
      .lean();
    expect(logs).toHaveLength(2);
    expect(logs.map((l) => l.field).sort()).toEqual(['commissionPct', 'reminderMinutes']);
    expect(logs.find((l) => l.field === 'commissionPct')).toMatchObject({
      oldValue: 20,
      newValue: 30,
      changedBy: admin.user._id,
    });

    await put(admin.auth, { commissionPct: 30 });
    expect(
      await SettingChangeLog.countDocuments({
        entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING,
        field: 'commissionPct',
      }),
    ).toBe(1);
  });

  it('rolls back settings when audit insert fails', async () => {
    const admin = await adminAuth();
    await makeSettings();
    const spy = jest.spyOn(SettingChangeLog, 'insertMany').mockRejectedValueOnce(new Error('audit down'));

    expect((await put(admin.auth, { commissionPct: 40 })).status).toBeGreaterThanOrEqual(500);
    expect((await PlatformSetting.findOne().lean())!.commissionPct).toBe(20);
    expect(
      await SettingChangeLog.countDocuments({ entityType: SETTING_CHANGE_ENTITY_TYPE.PLATFORM_SETTING }),
    ).toBe(0);

    spy.mockRestore();
  });

  it('history returns only platform_setting entries, newest first, paginated', async () => {
    const admin = await adminAuth();
    const settings = await makeSettings();
    const { doctor } = await makeDoctor({ online: false });

    // Doctor payout-mode audit must not appear in settings history.
    await request(app)
      .put(`/api/v1/admin/doctors/${doctor._id}/payout-mode`)
      .set(admin.auth)
      .send({ payoutMode: 'retainer' });

    await put(admin.auth, { commissionPct: 22 });
    await put(admin.auth, { minWalletPaise: 12000 });
    await put(admin.auth, { reminderMinutes: 50 });

    const res = await history(admin.auth, { page: 1, limit: 2 });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPage: 2 });
    expect(res.body.data.every((r: { entityType: string }) => r.entityType === 'platform_setting')).toBe(
      true,
    );
    expect(res.body.data[0].field).toBe('reminderMinutes');
    expect(res.body.data[1].field).toBe('minWalletPaise');

    // Who changed it (dashboard gap 15): the admin's name, even after the account is deleted.
    expect(res.body.data[0].changedBy).toBe(String(admin.user._id));
    expect(res.body.data[0].changedByAdmin).toEqual({ id: String(admin.user._id), name: 'Admin', email: admin.user.email });
    await User.updateOne({ _id: admin.user._id }, { $set: { isDeleted: true } });
    const other = await adminAuth();
    expect((await history(other.auth, { page: 1, limit: 1 })).body.data[0].changedByAdmin).toMatchObject({ name: 'Admin' });

    const page2 = await history(other.auth, { page: 2, limit: 2 });
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].field).toBe('commissionPct');
    expect(page2.body.data[0].entityId).toBe(String(settings._id));

    // Doctor audit exists but is excluded.
    expect(
      await SettingChangeLog.countDocuments({ entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR }),
    ).toBe(1);
  });

  it('does not change doctor payout-mode audit behavior', async () => {
    const admin = await adminAuth();
    await makeSettings();
    const { doctor } = await makeDoctor({ online: false });
    const res = await request(app)
      .put(`/api/v1/admin/doctors/${doctor._id}/payout-mode`)
      .set(admin.auth)
      .send({ payoutMode: 'retainer' });
    expect(res.status).toBe(200);
    expect((await Doctor.findById(doctor._id).lean())!.payoutMode).toBe('retainer');
    expect(
      await SettingChangeLog.countDocuments({
        entityType: SETTING_CHANGE_ENTITY_TYPE.DOCTOR,
        field: 'payoutMode',
      }),
    ).toBe(1);
  });
});
