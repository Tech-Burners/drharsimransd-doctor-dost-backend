// Phase 9 Task 9.8: PUT /admin/doctors/:id/payout-mode + SettingChangeLog. Real replica set.
import mongoose from 'mongoose';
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
import { Doctor } from './doctor.model';
import { WithdrawalRequest } from '../withdrawalRequest/withdrawalRequest.model';

describe('Phase 9: PUT /admin/doctors/:id/payout-mode', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin',
      email: `po-admin-${Math.random()}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const putMode = (auth: Record<string, string> | undefined, id: unknown, body: object) => {
    const req = request(app).put(`/api/v1/admin/doctors/${id}/payout-mode`);
    if (auth) req.set(auth);
    return req.send(body);
  };

  it('rejects unauthenticated and non-admin requests', async () => {
    const { doctor } = await makeDoctor({ online: false });
    const patient = await makePatient(0);
    expect((await putMode(undefined, doctor._id, { payoutMode: 'retainer' })).status).toBe(401);
    expect((await putMode(patient.auth, doctor._id, { payoutMode: 'retainer' })).status).toBe(403);
    const doc = await makeDoctor({ online: false });
    expect((await putMode(doc.auth, doctor._id, { payoutMode: 'retainer' })).status).toBe(403);
  });

  it('admin can update payout mode to retainer and back to commission', async () => {
    const admin = await adminAuth();
    const { doctor } = await makeDoctor({ online: false });
    expect(doctor.payoutMode).toBe('commission');

    const toRetainer = await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' });
    expect(toRetainer.status).toBe(200);
    expect(toRetainer.body.data).toEqual({ id: String(doctor._id), payoutMode: 'retainer' });
    expect((await Doctor.findById(doctor._id).lean())!.payoutMode).toBe('retainer');

    const toCommission = await putMode(admin.auth, doctor._id, { payoutMode: 'commission' });
    expect(toCommission.status).toBe(200);
    expect(toCommission.body.data.payoutMode).toBe('commission');
  });

  it('rejects invalid mode, unknown fields, and client-supplied identifiers', async () => {
    const admin = await adminAuth();
    const { doctor, user } = await makeDoctor({ online: false });

    expect((await putMode(admin.auth, doctor._id, { payoutMode: 'salary' })).status).toBe(400);
    expect((await putMode(admin.auth, doctor._id, { payoutMode: 'retainer', extra: true })).status).toBe(400);
    expect(
      (await putMode(admin.auth, doctor._id, { payoutMode: 'retainer', userId: String(user._id) })).status,
    ).toBe(400);
    expect(
      (await putMode(admin.auth, doctor._id, { payoutMode: 'retainer', doctorId: String(doctor._id) }))
        .status,
    ).toBe(400);
    expect((await Doctor.findById(doctor._id).lean())!.payoutMode).toBe('commission');
  });

  it('missing and soft-deleted doctors return 404', async () => {
    const admin = await adminAuth();
    expect((await putMode(admin.auth, new mongoose.Types.ObjectId(), { payoutMode: 'retainer' })).status).toBe(
      404,
    );
    expect((await putMode(admin.auth, 'not-an-id', { payoutMode: 'retainer' })).status).toBe(400);

    const { doctor } = await makeDoctor({ online: false });
    await Doctor.collection.updateOne({ _id: doctor._id }, { $set: { isDeleted: true } });
    expect((await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' })).status).toBe(404);
  });

  it('writes SettingChangeLog with old/new and admin actor only when value changes', async () => {
    const admin = await adminAuth();
    const { doctor } = await makeDoctor({ online: false });

    await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' });
    const logs = await SettingChangeLog.find({ entityId: doctor._id, field: 'payoutMode' }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      entityType: 'doctor',
      field: 'payoutMode',
      oldValue: 'commission',
      newValue: 'retainer',
      changedBy: admin.user._id,
    });

    // Same value again — no second audit row (rates convention).
    await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' });
    expect(await SettingChangeLog.countDocuments({ entityId: doctor._id, field: 'payoutMode' })).toBe(1);
  });

  it('rolls back the doctor update if SettingChangeLog insert fails', async () => {
    const admin = await adminAuth();
    const { doctor } = await makeDoctor({ online: false });
    const spy = jest.spyOn(SettingChangeLog, 'create').mockRejectedValueOnce(new Error('audit down'));

    const res = await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect((await Doctor.findById(doctor._id).lean())!.payoutMode).toBe('commission');
    expect(await SettingChangeLog.countDocuments({ entityId: doctor._id })).toBe(0);

    spy.mockRestore();
  });

  it('doctor self-service profile still cannot modify payoutMode', async () => {
    const { doctor, auth } = await makeDoctor({ online: false });
    const res = await request(app).put('/api/v1/doctor/profile').set(auth).send({ payoutMode: 'retainer' });
    expect(res.status).toBe(400);
    expect((await Doctor.findById(doctor._id).lean())!.payoutMode).toBe('commission');
  });

  it('does not alter existing withdrawal requests when mode changes', async () => {
    const admin = await adminAuth();
    const { doctor, user } = await makeDoctor({ online: false });
    const wr = await WithdrawalRequest.create({
      doctorId: doctor._id,
      amountPaise: 10000,
      destinationType: 'upi',
      destinationSnapshot: { type: 'upi', upiId: 'doc@upi' },
      status: 'pending',
      requestedAt: new Date(),
    });

    expect((await putMode(admin.auth, doctor._id, { payoutMode: 'retainer' })).status).toBe(200);
    const after = (await WithdrawalRequest.findById(wr._id).lean())!;
    expect(after.status).toBe('pending');
    expect(after.amountPaise).toBe(10000);
    expect(String(after.doctorId)).toBe(String(doctor._id));
    expect(String(user._id)).toBeTruthy();
  });
});
