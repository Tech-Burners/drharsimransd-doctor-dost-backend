// Phase 8 Task 8.2e: GET /doctors and GET /doctors/:id. Real replica set.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from './doctor.model';
import { presenceService } from '../presence/presence.service';
import { User } from '../user/user.model';
import { Call } from '../call/call.model';

describe('Phase 8: GET /doctors (public list & detail)', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  const list = (query: Record<string, string | number | boolean> = {}) =>
    request(app).get('/api/v1/doctors').query(query);

  const detail = (id: string) => request(app).get(`/api/v1/doctors/${id}`);

  const sensitiveKeys = [
    'pan',
    'bankAccountNumber',
    'bankAccountName',
    'bankIfsc',
    'bankName',
    'upiId',
    'preferredPayout',
    'commissionPercent',
    'payoutMode',
    'approvalStatus',
    'email',
    'phone',
    'password',
    'userId',
    'certificatePath',
    'signaturePath',
  ];

  const assertNoSensitive = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    for (const key of sensitiveKeys) {
      expect(raw).not.toMatch(new RegExp(`"${key}"`));
    }
  };

  it('lists only approved doctors and excludes pending / deleted', async () => {
    const approved = await makeDoctor({ online: false });
    const pending = await makeDoctor({ online: false, approved: false });
    const deleted = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: deleted.doctor._id }, { $set: { isDeleted: true } });

    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const ids = (res.body.data as Array<{ id: string }>).map((d) => d.id);
    expect(ids).toContain(String(approved.doctor._id));
    expect(ids).not.toContain(String(pending.doctor._id));
    expect(ids).not.toContain(String(deleted.doctor._id));
    expect(res.body.meta).toMatchObject({ page: 1, total: expect.any(Number) });
    assertNoSensitive(res.body);
  });

  it('filters by specialty', async () => {
    const gp = await makeDoctor({ online: false });
    const cardio = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: gp.doctor._id }, { $set: { specialty: 'general_physician' } });
    await Doctor.updateOne({ _id: cardio.doctor._id }, { $set: { specialty: 'cardiologist' } });

    const res = await list({ specialty: 'general_physician' });
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string; specialty: string }>).map((d) => d.id);
    expect(ids).toContain(String(gp.doctor._id));
    expect(ids).not.toContain(String(cardio.doctor._id));
    expect(res.body.data.every((d: { specialty: string }) => d.specialty === 'general_physician')).toBe(
      true,
    );
  });

  it('filters by online (Mongo isOnline cache)', async () => {
    // heartbeat alone does not write the Mongo cache; goOnline does (presence contract).
    const on = await makeDoctor({ online: false });
    const off = await makeDoctor({ online: false });
    expect(await presenceService.goOnline(String(on.user._id))).toBe(String(on.doctor._id));

    const onlineOnly = await list({ online: 'true' });
    expect(onlineOnly.status).toBe(200);
    const onlineIds = (onlineOnly.body.data as Array<{ id: string }>).map((d) => d.id);
    expect(onlineIds).toContain(String(on.doctor._id));
    expect(onlineIds).not.toContain(String(off.doctor._id));

    const offlineOnly = await list({ online: 'false' });
    expect(offlineOnly.status).toBe(200);
    const offlineIds = (offlineOnly.body.data as Array<{ id: string }>).map((d) => d.id);
    expect(offlineIds).toContain(String(off.doctor._id));
    expect(offlineIds).not.toContain(String(on.doctor._id));
  });

  it('sorts by public ratingAvg descending; a private-review doctor sorts as unrated', async () => {
    const low = await makeDoctor({ online: false });
    const high = await makeDoctor({ online: false });
    const mid = await makeDoctor({ online: false });
    const hiddenStar = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: low.doctor._id }, { $set: { ratingAvg: 2.1, ratingCount: 3, reviewsPublic: true } });
    await Doctor.updateOne({ _id: mid.doctor._id }, { $set: { ratingAvg: 3.5, ratingCount: 2, reviewsPublic: true } });
    await Doctor.updateOne({ _id: high.doctor._id }, { $set: { ratingAvg: 4.8, ratingCount: 10, reviewsPublic: true } });
    // Highest real rating, but private: must not float to the top or expose its numbers.
    await Doctor.updateOne({ _id: hiddenStar.doctor._id }, { $set: { ratingAvg: 5, ratingCount: 40 } });

    const res = await list({ limit: 50 });
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map((d) => d.id);
    const iHigh = ids.indexOf(String(high.doctor._id));
    const iMid = ids.indexOf(String(mid.doctor._id));
    const iLow = ids.indexOf(String(low.doctor._id));
    expect(iHigh).toBeGreaterThanOrEqual(0);
    expect(iHigh).toBeLessThan(iMid);
    expect(iMid).toBeLessThan(iLow);
    const iHidden = ids.indexOf(String(hiddenStar.doctor._id));
    expect(iHidden).toBeGreaterThan(iLow);
    const hiddenRow = (res.body.data as Array<Record<string, unknown>>)[iHidden];
    expect(hiddenRow).toMatchObject({ reviewsPublic: false, ratingAvg: null, ratingCount: null });
  });

  it('paginates and rejects invalid query params', async () => {
    await makeDoctor({ online: false });
    await makeDoctor({ online: false });
    await makeDoctor({ online: false });

    const page1 = await list({ page: 1, limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPage: 2 });

    const page2 = await list({ page: 2, limit: 2 });
    expect(page2.status).toBe(200);
    expect(page2.body.data).toHaveLength(1);

    expect((await list({ specialty: 'not_real' })).status).toBe(400);
    expect((await list({ online: 'yes' })).status).toBe(400);
    expect((await list({ page: 0 })).status).toBe(400);
    expect((await list({ limit: 51 })).status).toBe(400);
    expect((await list({ approvalStatus: 'approved' })).status).toBe(400);
    expect((await list({ sort: 'rating' })).status).toBe(400);
  });

  it('search: case-insensitive name or specialty, combined with the other filters and paging', async () => {
    const rahman = await makeDoctor({ online: false });
    const das = await makeDoctor({ online: false });
    const sen = await makeDoctor({ online: false });
    await User.updateOne({ _id: rahman.user._id }, { $set: { name: 'Dr Anisur RAHMAN' } });
    await User.updateOne({ _id: das.user._id }, { $set: { name: 'Dr Mitali Das' } });
    await User.updateOne({ _id: sen.user._id }, { $set: { name: 'Dr Sen' } });
    await Doctor.updateOne({ _id: rahman.doctor._id }, { $set: { specialty: 'cardiologist', isOnline: true } });
    await Doctor.updateOne({ _id: das.doctor._id }, { $set: { specialty: 'general_physician' } });
    await Doctor.updateOne({ _id: sen.doctor._id }, { $set: { specialty: 'cardiologist' } });
    const ids = async (q: Record<string, string | number>) => {
      const res = await list(q);
      expect(res.status).toBe(200);
      return { ids: (res.body.data as Array<{ id: string }>).map((d) => d.id).sort(), total: res.body.meta.total };
    };

    expect((await ids({ search: 'rahman' })).ids).toEqual([String(rahman.doctor._id)]);
    expect((await ids({ search: 'CARDIO' })).ids).toEqual([String(rahman.doctor._id), String(sen.doctor._id)].sort());
    expect((await ids({ search: 'general physician' })).ids).toEqual([String(das.doctor._id)]);
    expect((await ids({ search: 'cardio', online: 'true' })).ids).toEqual([String(rahman.doctor._id)]);
    expect((await ids({ search: 'cardio', specialty: 'general_physician' })).ids).toEqual([]);
    const paged = await ids({ search: 'dr ', limit: 2, page: 2 });
    expect(paged.total).toBe(3);
    expect(paged.ids).toHaveLength(1);
    expect((await ids({ search: 'nobody-like-this' })).total).toBe(0);
    expect((await ids({ search: '.*' })).total).toBe(0); // regex characters are literal
    expect((await list({ search: '' })).status).toBe(400);
    expect((await list({ search: 'x'.repeat(61) })).status).toBe(400);
  });

  it('consultationsCount: charged calls that ended (completed or low balance) on the list and the detail', async () => {
    const d = await makeDoctor({ online: false });
    const other = await makeDoctor({ online: false });
    const call = (doctorId: unknown, status: string, extra: Record<string, unknown> = {}) =>
      Call.collection.insertOne({ agoraChannelName: `cc-${Math.random()}`, doctorId, patientId: d.user._id, status, grossPaise: 3000, isFreeShortCall: false, ...extra });
    await call(d.doctor._id, 'completed');
    await call(d.doctor._id, 'ended_low_balance');
    await call(d.doctor._id, 'completed', { grossPaise: 0, isFreeShortCall: true }); // free short call
    await call(d.doctor._id, 'missed', { grossPaise: 0 });
    await call(d.doctor._id, 'rejected', { grossPaise: 0 });
    await call(d.doctor._id, 'active');
    await call(other.doctor._id, 'completed');

    const card = (await list()).body.data.find((x: { id: string }) => x.id === String(d.doctor._id));
    expect(card.consultationsCount).toBe(2);
    expect((await detail(String(d.doctor._id))).body.data.consultationsCount).toBe(2);
    const fresh = await makeDoctor({ online: false });
    expect((await detail(String(fresh.doctor._id))).body.data.consultationsCount).toBe(0);
  });

  it('returns public detail fields for an approved doctor', async () => {
    const { doctor, user } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    await Doctor.updateOne(
      { _id: doctor._id },
      {
        $set: {
          bio: 'Agartala GP',
          qualification: 'MBBS',
          specialty: 'general_physician',
          registrationNumber: 'TRIP-1',
          medicalCouncil: 'TMC',
          experienceYears: 5,
          languagesSpoken: ['en'],
          conditionsTreated: ['fever'],
          isAvailableForUrgentCalls: true,
          ratingAvg: 4.2,
          ratingCount: 7,
          reviewsPublic: true,
          pan: 'ABCDE1234F',
          bankAccountNumber: '999988887777',
          upiId: 'secret@upi',
          commissionPercent: 15,
        },
      },
    );

    const res = await detail(String(doctor._id));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: String(doctor._id),
      name: user.name,
      bio: 'Agartala GP',
      specialty: 'general_physician',
      consultationRateDayPaise: 1500,
      consultationRateNightPaise: 2500,
      ratingAvg: 4.2,
      ratingCount: 7,
      isAvailableForUrgentCalls: true,
    });
    assertNoSensitive(res.body);
    expect(res.body.data.pan).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('ABCDE1234F');
    expect(JSON.stringify(res.body)).not.toContain('999988887777');
    expect(JSON.stringify(res.body)).not.toContain('secret@upi');

    // Reviews made private again: the aggregate is withheld too.
    await Doctor.updateOne({ _id: doctor._id }, { $set: { reviewsPublic: false } });
    const priv = await detail(String(doctor._id));
    expect(priv.body.data).toMatchObject({ reviewsPublic: false, ratingAvg: null, ratingCount: null });
  });

  it('returns 404 for missing, unapproved, and deleted doctors', async () => {
    const pending = await makeDoctor({ online: false, approved: false });
    const deleted = await makeDoctor({ online: false });
    await Doctor.updateOne({ _id: deleted.doctor._id }, { $set: { isDeleted: true } });

    expect((await detail(String(pending.doctor._id))).status).toBe(404);
    expect((await detail(String(deleted.doctor._id))).status).toBe(404);
    expect((await detail('aaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await detail('not-an-id')).status).toBe(400);
  });

  it('does not require authentication', async () => {
    const { doctor } = await makeDoctor({ online: false });
    expect((await list()).status).toBe(200);
    expect((await detail(String(doctor._id))).status).toBe(200);
  });

  it('leaves doctor self-service endpoints working', async () => {
    const { auth } = await makeDoctor({ online: false, day: 1500, night: 2500 });
    const rates = await request(app)
      .post('/api/v1/doctor/rate-requests')
      .set(auth)
      .send({ consultationRateDayPaise: 1600, consultationRateNightPaise: 2600 });
    expect(rates.status).toBe(201);
    expect(rates.body.data.requested.consultationRateDayPaise).toBe(1600);

    const profile = await request(app)
      .put('/api/v1/doctor/profile')
      .set(auth)
      .send({ bio: 'still works' });
    expect(profile.status).toBe(200);
    expect(profile.body.data.bio).toBe('still works');
  });
});
