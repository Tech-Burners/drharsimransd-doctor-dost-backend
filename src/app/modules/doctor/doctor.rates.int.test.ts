// PUT /doctor/rates is retired as a write (client decision 2026-12-15: the admin controls every
// doctor's rates; doctors propose through POST /doctor/rate-requests). Real replica set.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, makeSettings, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from './doctor.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { RateRequest } from '../rateRequest/rateRequest.model';

describe('PUT /doctor/rates (retired)', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const putRates = (auth: Record<string, string>, body: object) =>
    request(app).put('/api/v1/doctor/rates').set(auth).send(body);

  it.each(['commission', 'retainer'])('a %s doctor gets 403 pointing at POST /doctor/rate-requests; nothing changes', async (payoutMode) => {
    const { doctor, auth } = await makeDoctor({ online: false, day: 1500, night: 2500, payoutMode });
    const res = await putRates(auth, { consultationRateDayPaise: 2000, consultationRateNightPaise: 3000 });
    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('POST /doctor/rate-requests');

    expect(await Doctor.findById(doctor._id).lean()).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
    expect(await SettingChangeLog.countDocuments({ entityId: doctor._id })).toBe(0);
    // No request is created behind the client's back either.
    expect(await RateRequest.countDocuments({ doctorId: doctor._id })).toBe(0);
  });

  it('answers 403 whatever the body (an old app build gets the same clear message)', async () => {
    const { auth } = await makeDoctor({ online: false });
    for (const body of [{}, { consultationRateDayPaise: 1500.5 }, { commissionPercent: 0 }]) {
      const res = await putRates(auth, body);
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('POST /doctor/rate-requests');
    }
  });

  it('rejects patients and unauthenticated callers', async () => {
    const patient = await makePatient();
    expect((await putRates(patient.auth, { consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 })).status).toBe(403);
    expect(
      (await request(app).put('/api/v1/doctor/rates').send({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 })).status,
    ).toBe(401);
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
});
