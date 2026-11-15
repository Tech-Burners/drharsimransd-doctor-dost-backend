// Phase 8 Task 8.2b: PUT /doctor/rates + SettingChangeLog. Real replica set.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, makeSettings, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from './doctor.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { Call } from '../call/call.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';

describe('Phase 8: PUT /doctor/rates', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const putRates = (auth: Record<string, string>, body: object) =>
    request(app).put('/api/v1/doctor/rates').set(auth).send(body);

  it('updates day and night rates and stamps rateUpdatedAt', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    const before = Date.now();
    const res = await putRates(auth, {
      consultationRateDayPaise: 2000,
      consultationRateNightPaise: 3000,
    });
    const after = Date.now();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      consultationRateDayPaise: 2000,
      consultationRateNightPaise: 3000,
    });
    expect(new Date(res.body.data.rateUpdatedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(res.body.data.rateUpdatedAt).getTime()).toBeLessThanOrEqual(after);

    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row).toMatchObject({
      consultationRateDayPaise: 2000,
      consultationRateNightPaise: 3000,
    });
    expect(row.rateUpdatedAt).toBeInstanceOf(Date);
  });

  it('rejects floats and invalid rates', async () => {
    const { auth } = await makeDoctor({ online: false });
    expect(
      (await putRates(auth, { consultationRateDayPaise: 1500.5, consultationRateNightPaise: 2500 })).status,
    ).toBe(400);
    expect(
      (await putRates(auth, { consultationRateDayPaise: -100, consultationRateNightPaise: 2500 })).status,
    ).toBe(400);
    expect(
      (await putRates(auth, { consultationRateDayPaise: 0, consultationRateNightPaise: 2500 })).status,
    ).toBe(400);
    expect(
      (await putRates(auth, { consultationRateDayPaise: '1500', consultationRateNightPaise: 2500 })).status,
    ).toBe(400);
  });

  it('rejects unauthorized body fields (strict schema)', async () => {
    const { auth, doctor } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    const res = await putRates(auth, {
      consultationRateDayPaise: 1800,
      consultationRateNightPaise: 2800,
      commissionPercent: 10,
      doctorId: String(doctor._id),
    });
    expect(res.status).toBe(400);
    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row.consultationRateDayPaise).toBe(1500);
    expect(row.commissionPercent).toBeNull();
  });

  it('Doctor A cannot change Doctor B rates (subject from token only)', async () => {
    const a = await makeDoctor({ online: false, day: 1500, night: 2500 });
    const b = await makeDoctor({ online: false, day: 1600, night: 2600 });

    const res = await putRates(a.auth, {
      consultationRateDayPaise: 9999,
      consultationRateNightPaise: 8888,
    });
    expect(res.status).toBe(200);

    const rowA = (await Doctor.findById(a.doctor._id).lean())!;
    const rowB = (await Doctor.findById(b.doctor._id).lean())!;
    expect(rowA.consultationRateDayPaise).toBe(9999);
    expect(rowB).toMatchObject({ consultationRateDayPaise: 1600, consultationRateNightPaise: 2600 });
  });

  it('writes SettingChangeLog old/new for each changed field only', async () => {
    const { doctor, auth, user } = await makeDoctor({ online: false, day: 1500, night: 2500 });

    await putRates(auth, {
      consultationRateDayPaise: 2000,
      consultationRateNightPaise: 2500, // night unchanged
    });

    const logs = await SettingChangeLog.find({ entityId: doctor._id }).sort({ field: 1 }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      entityType: 'doctor',
      field: 'consultationRateDayPaise',
      oldValue: 1500,
      newValue: 2000,
      changedBy: user._id,
    });

    await putRates(auth, {
      consultationRateDayPaise: 2000,
      consultationRateNightPaise: 2500,
    });
    expect(await SettingChangeLog.countDocuments({ entityId: doctor._id })).toBe(1);
  });

  it('does not alter an existing Call rate snapshot', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    const patient = await makePatient(0);
    const call = await Call.create({
      patientId: patient.user._id,
      doctorId: doctor._id,
      status: 'completed',
      timeSlot: 'day',
      isUrgent: false,
      ratePaisePerMin: 1500,
      maxAffordableSeconds: 600,
      agoraChannelName: `ch-rates-${doctor._id}`,
      agoraUidPatient: '1',
      agoraUidDoctor: '2',
      commissionPercentSnapshot: 20,
      prescriptionStatus: 'not_required',
    });

    await putRates(auth, {
      consultationRateDayPaise: 4000,
      consultationRateNightPaise: 5000,
    });

    const snap = (await Call.findById(call._id).lean())!;
    expect(snap.ratePaisePerMin).toBe(1500);
  });

  it('keeps GET /doctor/earnings working on the same /doctor mount', async () => {
    await makeSettings();
    const { doctor, auth } = await makeDoctor({ online: false });
    await DoctorEarning.create({
      callId: new mongoose.Types.ObjectId(),
      doctorId: doctor._id,
      grossPaise: 1000,
      commissionPaise: 200,
      netPaise: 800,
      status: 'released',
      heldAt: new Date(),
      releasedAt: new Date(),
    });

    const res = await request(app).get('/api/v1/doctor/earnings').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.summary.releasedPaise).toBe(800);
  });

  it('rejects patients and unauthenticated callers', async () => {
    const patient = await makePatient();
    const { auth } = await makeDoctor({ online: false });
    expect(
      (
        await putRates(patient.auth, {
          consultationRateDayPaise: 1500,
          consultationRateNightPaise: 2500,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app).put('/api/v1/doctor/rates').send({
          consultationRateDayPaise: 1500,
          consultationRateNightPaise: 2500,
        })
      ).status,
    ).toBe(401);
    // Sanity: doctor still works
    expect(
      (
        await putRates(auth, {
          consultationRateDayPaise: 1500,
          consultationRateNightPaise: 2500,
        })
      ).status,
    ).toBe(200);
  });
});
