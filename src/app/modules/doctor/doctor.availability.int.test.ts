// Phase 8 Task 8.2d: PUT /doctor/availability. Real replica set + FakeRedis (presence store).
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { Doubles, installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from './doctor.model';
import { presenceService, presenceKey } from '../presence/presence.service';

describe('Phase 8: PUT /doctor/availability', () => {
  useTestDb();
  let d: Doubles;
  beforeEach(() => {
    d = installDoubles();
  });
  afterAll(removeDoubles);

  const putAvail = (auth: Record<string, string>, body: object) =>
    request(app).put('/api/v1/doctor/availability').set(auth).send(body);

  const withPayout = async (doctorId: unknown) => {
    await Doctor.updateOne(
      { _id: doctorId },
      {
        $set: {
          preferredPayout: 'bank',
          bankAccountName: 'Asha Rao',
          bankAccountNumber: '123456789012',
          bankName: 'SBI',
          bankIfsc: 'SBIN0000123',
        },
      },
    );
  };

  const readyDoctor = async (opts: Parameters<typeof makeDoctor>[0] = {}) => {
    const doc = await makeDoctor({ online: false, day: 1500, night: 2500, phoneVerified: true, ...opts });
    await withPayout(doc.doctor._id);
    return doc;
  };

  it('goes online when phone, rates and payout destination are ready', async () => {
    const { doctor, auth } = await readyDoctor();
    const res = await putAvail(auth, { isOnline: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ isOnline: true });
    expect(await presenceService.isOnline(String(doctor._id))).toBe(true);
    expect((await Doctor.findById(doctor._id).lean())!.isOnline).toBe(true);
    expect(await d.redis.ttl(presenceKey(String(doctor._id)))).toBeGreaterThan(0);
  });

  it('goes offline via presenceService', async () => {
    const { doctor, auth, user } = await readyDoctor();
    await presenceService.goOnline(String(user._id));
    expect(await presenceService.isOnline(String(doctor._id))).toBe(true);

    const res = await putAvail(auth, { isOnline: false });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ isOnline: false });
    expect(await presenceService.isOnline(String(doctor._id))).toBe(false);
    expect((await Doctor.findById(doctor._id).lean())!.isOnline).toBe(false);
    expect(await d.redis.ttl(presenceKey(String(doctor._id)))).toBe(-2);
  });

  it('rejects unauthenticated and non-doctor callers', async () => {
    const patient = await makePatient();
    expect((await putAvail(patient.auth, { isOnline: true })).status).toBe(403);
    expect((await request(app).put('/api/v1/doctor/availability').send({ isOnline: true })).status).toBe(401);
    expect((await putAvail((await readyDoctor()).auth, { isOnline: 'yes' })).status).toBe(400);
    expect((await putAvail((await readyDoctor()).auth, { isOnline: true, doctorId: 'x' })).status).toBe(400);
  });

  it('rejects missing phone verification without changing presence', async () => {
    const { doctor, auth } = await readyDoctor({ phoneVerified: false });
    const res = await putAvail(auth, { isOnline: true });
    expect(res.status).toBe(403);
    expect(await presenceService.isOnline(String(doctor._id))).toBe(false);
    expect((await Doctor.findById(doctor._id).lean())!.isOnline).toBe(false);
  });

  it('rejects missing day/night rates without changing presence', async () => {
    const { doctor, auth } = await makeDoctor({
      online: false,
      day: null,
      night: null,
      phoneVerified: true,
    });
    await withPayout(doctor._id);
    const res = await putAvail(auth, { isOnline: true });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/approved by the admin/);
    expect(await presenceService.isOnline(String(doctor._id))).toBe(false);
    expect((await Doctor.findById(doctor._id).lean())!.isOnline).toBe(false);
  });

  it('a pending rate request is not enough to go online', async () => {
    const { doctor, auth } = await makeDoctor({ online: false, day: null, night: null, phoneVerified: true });
    await withPayout(doctor._id);
    const sent = await request(app)
      .post('/api/v1/doctor/rate-requests')
      .set(auth)
      .send({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
    expect(sent.status).toBe(201);
    const res = await putAvail(auth, { isOnline: true });
    expect(res.status).toBe(422);
    expect(await presenceService.isOnline(String(doctor._id))).toBe(false);
  });

  it('rejects missing or incomplete payout destination without changing presence', async () => {
    const noPref = await makeDoctor({ online: false, day: 1500, night: 2500 });
    expect((await putAvail(noPref.auth, { isOnline: true })).status).toBe(422);
    expect(await presenceService.isOnline(String(noPref.doctor._id))).toBe(false);

    const bankIncomplete = await makeDoctor({ online: false, day: 1500, night: 2500 });
    await Doctor.updateOne(
      { _id: bankIncomplete.doctor._id },
      { $set: { preferredPayout: 'bank', bankAccountName: 'A', bankAccountNumber: null, bankIfsc: null } },
    );
    expect((await putAvail(bankIncomplete.auth, { isOnline: true })).status).toBe(422);
    expect(await presenceService.isOnline(String(bankIncomplete.doctor._id))).toBe(false);

    const upiIncomplete = await makeDoctor({ online: false, day: 1500, night: 2500 });
    await Doctor.updateOne({ _id: upiIncomplete.doctor._id }, { $set: { preferredPayout: 'upi', upiId: null } });
    expect((await putAvail(upiIncomplete.auth, { isOnline: true })).status).toBe(422);
    expect((await Doctor.findById(upiIncomplete.doctor._id).lean())!.isOnline).toBe(false);
  });

  it('uses actor.userId only — Doctor A online does not affect Doctor B', async () => {
    const a = await readyDoctor();
    const b = await readyDoctor();
    expect((await putAvail(a.auth, { isOnline: true })).status).toBe(200);
    expect(await presenceService.isOnline(String(a.doctor._id))).toBe(true);
    expect(await presenceService.isOnline(String(b.doctor._id))).toBe(false);
    expect((await Doctor.findById(b.doctor._id).lean())!.isOnline).toBe(false);
  });

  it('leaves existing presence heartbeat semantics unchanged', async () => {
    const { doctor, user } = await readyDoctor();
    await presenceService.goOnline(String(user._id));
    const spy = jest.spyOn(Doctor, 'updateOne');
    await presenceService.heartbeat(String(doctor._id));
    // heartbeat must not write Mongo (existing contract)
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(await presenceService.isOnline(String(doctor._id))).toBe(true);
  });
});
