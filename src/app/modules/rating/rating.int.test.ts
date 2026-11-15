// Phase 8 Ratings HTTP. Real replica set.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, removeDoubles } from '../../../test/helpers/callFixtures';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { issueTokenPair } from '../auth/auth.tokens';
import { Rating } from './rating.model';

describe('Phase 8: Ratings HTTP', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  let channelSeq = 0;
  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin',
      email: `rating-admin-${Math.random()}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };

  const completedCall = async (opts: {
    status?: string;
    isFreeShortCall?: boolean;
    patient?: Awaited<ReturnType<typeof makePatient>>;
    doctor?: Awaited<ReturnType<typeof makeDoctor>>;
  } = {}) => {
    const patient = opts.patient ?? (await makePatient(0));
    const doctor = opts.doctor ?? (await makeDoctor({ online: false }));
    channelSeq += 1;
    const call = await Call.create({
      patientId: patient.user._id,
      doctorId: doctor.doctor._id,
      status: opts.status ?? 'completed',
      timeSlot: 'day',
      isUrgent: false,
      ratePaisePerMin: 1500,
      maxAffordableSeconds: 600,
      agoraChannelName: `ch-rating-${channelSeq}-${doctor.doctor._id}`,
      agoraUidPatient: '1',
      agoraUidDoctor: '2',
      commissionPercentSnapshot: 20,
      prescriptionStatus: 'not_required',
      isFreeShortCall: opts.isFreeShortCall ?? false,
      durationSeconds: 120,
      billedMinutes: 2,
      grossPaise: 3000,
    });
    return { patient, doctor, call };
  };

  const rate = (auth: Record<string, string>, callId: unknown, body: object) =>
    request(app).post(`/api/v1/calls/${callId}/rating`).set(auth).send(body);

  const publicList = (doctorId: unknown, query: Record<string, number> = {}) =>
    request(app).get(`/api/v1/doctors/${doctorId}/ratings`).query(query);

  const adminList = (auth: Record<string, string>, query: Record<string, number> = {}) =>
    request(app).get('/api/v1/admin/ratings').set(auth).query(query);

  const hide = (auth: Record<string, string>, ratingId: unknown, body: object) =>
    request(app).post(`/api/v1/admin/ratings/${ratingId}/hide`).set(auth).send(body);

  describe('POST /calls/:id/rating', () => {
    it('lets a patient rate their own completed call and updates aggregates', async () => {
      const { patient, doctor, call } = await completedCall();
      const res = await rate(patient.auth, call._id, { stars: 5, comment: 'Clear advice' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        callId: String(call._id),
        doctorId: String(doctor.doctor._id),
        stars: 5,
        comment: 'Clear advice',
      });

      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(1);
      expect(doc.ratingAvg).toBe(5);
    });

    it('rejects invalid stars and unknown body keys', async () => {
      const { patient, call } = await completedCall();
      expect((await rate(patient.auth, call._id, { stars: 0 })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 6 })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 3.5 })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 4, isPublic: false })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 4, patientDisplay: 'anonymous' })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 4, patientId: String(patient.user._id) })).status).toBe(400);
      expect((await rate(patient.auth, call._id, { stars: 4, doctorId: 'aaaaaaaaaaaaaaaaaaaaaaaa' })).status).toBe(400);
    });

    it('rejects unauthenticated and non-patient access', async () => {
      const { doctor, call } = await completedCall();
      expect((await request(app).post(`/api/v1/calls/${call._id}/rating`).send({ stars: 5 })).status).toBe(401);
      expect((await rate(doctor.auth, call._id, { stars: 5 })).status).toBe(403);
    });

    it('rejects another patient rating the call', async () => {
      const { call } = await completedCall();
      const other = await makePatient(0);
      expect((await rate(other.auth, call._id, { stars: 5 })).status).toBe(404);
    });

    it('rejects non-completed, ended_low_balance, and free short calls', async () => {
      const active = await completedCall({ status: 'active' });
      expect((await rate(active.patient.auth, active.call._id, { stars: 5 })).status).toBe(422);

      const low = await completedCall({ status: 'ended_low_balance' });
      expect((await rate(low.patient.auth, low.call._id, { stars: 5 })).status).toBe(422);

      const free = await completedCall({ isFreeShortCall: true });
      expect((await rate(free.patient.auth, free.call._id, { stars: 5 })).status).toBe(422);
      expect(await Rating.countDocuments({})).toBe(0);
    });

    it('rejects duplicate ratings', async () => {
      const { patient, call } = await completedCall();
      expect((await rate(patient.auth, call._id, { stars: 4 })).status).toBe(201);
      expect((await rate(patient.auth, call._id, { stars: 5 })).status).toBe(409);
      expect(await Rating.countDocuments({})).toBe(1);
    });

    it('concurrent submissions: one rating and one aggregate contribution', async () => {
      const { patient, doctor, call } = await completedCall();
      const results = await Promise.all([
        rate(patient.auth, call._id, { stars: 5 }),
        rate(patient.auth, call._id, { stars: 4 }),
      ]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(1);
      expect(await Rating.countDocuments({ callId: call._id })).toBe(1);
      const winner = results.find((r) => r.status === 201)!;
      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(1);
      expect(doc.ratingAvg).toBe(winner.body.data.stars);
    });

    it('averages multiple ratings for the same doctor', async () => {
      const doctor = await makeDoctor({ online: false });
      const a = await completedCall({ doctor });
      const b = await completedCall({ doctor });
      expect((await rate(a.patient.auth, a.call._id, { stars: 5 })).status).toBe(201);
      expect((await rate(b.patient.auth, b.call._id, { stars: 3 })).status).toBe(201);
      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(2);
      expect(doc.ratingAvg).toBe(4);
    });
  });

  describe('GET /doctors/:id/ratings', () => {
    it('paginates public non-hidden ratings only', async () => {
      const doctor = await makeDoctor({ online: false });
      const admin = await adminAuth();
      const calls = [];
      for (let i = 0; i < 3; i += 1) {
        const c = await completedCall({ doctor });
        await rate(c.patient.auth, c.call._id, { stars: 5, comment: `c${i}` });
        calls.push(c);
      }
      const hidden = await Rating.findOne({ callId: calls[0].call._id });
      await hide(admin.auth, hidden!._id, { reason: 'Off-topic content' });

      const page1 = await publicList(doctor.doctor._id, { page: 1, limit: 1 });
      expect(page1.status).toBe(200);
      expect(page1.body.data).toHaveLength(1);
      expect(page1.body.meta).toMatchObject({ page: 1, limit: 1, total: 2, totalPage: 2 });

      const all = await publicList(doctor.doctor._id, { limit: 20 });
      expect(all.body.data).toHaveLength(2);
      expect(all.body.data.every((r: { comment: string }) => r.comment !== 'c0')).toBe(true);
      expect(JSON.stringify(all.body)).not.toMatch(/"hiddenAt"/);
      expect(JSON.stringify(all.body)).not.toMatch(/"patientId"/);
      expect(JSON.stringify(all.body)).not.toMatch(/"isPublic"/);
    });

    it('returns empty list cleanly and 404 for unknown doctor', async () => {
      const doctor = await makeDoctor({ online: false });
      const empty = await publicList(doctor.doctor._id);
      expect(empty.status).toBe(200);
      expect(empty.body.data).toEqual([]);
      expect(empty.body.meta.total).toBe(0);

      expect((await publicList(new mongoose.Types.ObjectId())).status).toBe(404);
    });
  });

  describe('Admin list and hide', () => {
    it('admin lists all ratings; non-admin cannot', async () => {
      const admin = await adminAuth();
      const { patient, call, doctor } = await completedCall();
      await rate(patient.auth, call._id, { stars: 4 });

      const res = await adminList(admin.auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({
        doctorId: String(doctor.doctor._id),
        stars: 4,
        isPublic: true,
        hiddenAt: null,
      });

      expect((await adminList(patient.auth)).status).toBe(403);
      expect((await request(app).get('/api/v1/admin/ratings')).status).toBe(401);
    });

    it('hides a rating, removes it from public list and aggregates once', async () => {
      const admin = await adminAuth();
      const doctor = await makeDoctor({ online: false });
      const a = await completedCall({ doctor });
      const b = await completedCall({ doctor });
      await rate(a.patient.auth, a.call._id, { stars: 5 });
      await rate(b.patient.auth, b.call._id, { stars: 3 });
      expect((await Doctor.findById(doctor.doctor._id).lean())!.ratingAvg).toBe(4);

      const ratingA = (await Rating.findOne({ callId: a.call._id }).lean())!;
      const hideRes = await hide(admin.auth, ratingA._id, { reason: 'Contains personal data' });
      expect(hideRes.status).toBe(200);
      expect(hideRes.body.data).toMatchObject({
        alreadyHidden: false,
        hiddenReason: 'Contains personal data',
      });
      expect(String(hideRes.body.data.hiddenBy)).toBe(String(admin.user._id));

      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(1);
      expect(doc.ratingAvg).toBe(3);

      const publicRows = await publicList(doctor.doctor._id);
      expect(publicRows.body.data).toHaveLength(1);
      expect(publicRows.body.data[0].stars).toBe(3);

      // Idempotent second hide — no double decrement
      const again = await hide(admin.auth, ratingA._id, { reason: 'Contains personal data again' });
      expect(again.status).toBe(200);
      expect(again.body.data.alreadyHidden).toBe(true);
      expect((await Doctor.findById(doctor.doctor._id).lean())!.ratingCount).toBe(1);
      expect((await Doctor.findById(doctor.doctor._id).lean())!.ratingAvg).toBe(3);
    });

    it('concurrent hide: aggregate decrements once', async () => {
      const a1 = await adminAuth();
      const a2 = await adminAuth();
      const { patient, doctor, call } = await completedCall();
      await rate(patient.auth, call._id, { stars: 5 });
      const rating = (await Rating.findOne({ callId: call._id }).lean())!;

      const results = await Promise.all([
        hide(a1.auth, rating._id, { reason: 'Spam content one' }),
        hide(a2.auth, rating._id, { reason: 'Spam content two' }),
      ]);
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(results.filter((r) => r.body.data.alreadyHidden === false)).toHaveLength(1);
      expect(results.filter((r) => r.body.data.alreadyHidden === true)).toHaveLength(1);

      const row = (await Rating.findById(rating._id).lean())!;
      expect(row.hiddenAt).toBeTruthy();
      expect(await Rating.countDocuments({ _id: rating._id, hiddenAt: { $ne: null } })).toBe(1);

      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(0);
      expect(doc.ratingAvg).toBe(0);
      expect(doc.ratingCount).toBeGreaterThanOrEqual(0);
    });

    it('rejects invalid hide payload and unknown ids', async () => {
      const admin = await adminAuth();
      const { patient, call } = await completedCall();
      await rate(patient.auth, call._id, { stars: 5 });
      const rating = (await Rating.findOne({ callId: call._id }).lean())!;

      expect((await hide(admin.auth, rating._id, {})).status).toBe(400);
      expect((await hide(admin.auth, rating._id, { reason: 'no' })).status).toBe(400);
      expect((await hide(patient.auth, rating._id, { reason: 'Not allowed for patients' })).status).toBe(403);
      expect((await hide(admin.auth, new mongoose.Types.ObjectId(), { reason: 'Missing rating' })).status).toBe(404);
    });
  });

  describe('concurrency and aggregate atomicity', () => {
    it('concurrent create and hide for the same doctor leave aggregates matching visible ratings', async () => {
      const admin = await adminAuth();
      const doctor = await makeDoctor({ online: false });
      const existing = await completedCall({ doctor });
      expect((await rate(existing.patient.auth, existing.call._id, { stars: 5 })).status).toBe(201);
      const toHide = (await Rating.findOne({ callId: existing.call._id }).lean())!;

      const incoming = await completedCall({ doctor });

      const results = await Promise.all([
        rate(incoming.patient.auth, incoming.call._id, { stars: 3 }),
        hide(admin.auth, toHide._id, { reason: 'Concurrent moderation' }),
      ]);

      expect(results[0].status).toBe(201);
      expect(results[1].status).toBe(200);

      const visible = await Rating.find({
        doctorId: doctor.doctor._id,
        isPublic: true,
        hiddenAt: null,
      }).lean();
      expect(visible).toHaveLength(1);
      expect(visible[0].stars).toBe(3);

      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(1);
      expect(doc.ratingAvg).toBe(3);
      expect(doc.ratingCount).toBe(visible.length);
    });

    it('rolls back the rating if the Doctor aggregate update fails on create', async () => {
      const { patient, doctor, call } = await completedCall();
      const spy = jest.spyOn(Doctor, 'updateOne').mockRejectedValueOnce(new Error('aggregate write failed') as never);
      try {
        const res = await rate(patient.auth, call._id, { stars: 5 });
        expect(res.status).toBe(500);
      } finally {
        spy.mockRestore();
      }

      expect(await Rating.countDocuments({ callId: call._id })).toBe(0);
      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(0);
      expect(doc.ratingAvg).toBe(0);
    });

    it('rolls back hide if the Doctor aggregate update fails', async () => {
      const admin = await adminAuth();
      const { patient, doctor, call } = await completedCall();
      expect((await rate(patient.auth, call._id, { stars: 5 })).status).toBe(201);
      const rating = (await Rating.findOne({ callId: call._id }).lean())!;

      const spy = jest.spyOn(Doctor, 'updateOne').mockRejectedValueOnce(new Error('aggregate write failed') as never);
      try {
        const res = await hide(admin.auth, rating._id, { reason: 'Should not stick' });
        expect(res.status).toBe(500);
      } finally {
        spy.mockRestore();
      }

      const row = (await Rating.findById(rating._id).lean())!;
      expect(row.hiddenAt).toBeNull();
      const doc = (await Doctor.findById(doctor.doctor._id).lean())!;
      expect(doc.ratingCount).toBe(1);
      expect(doc.ratingAvg).toBe(5);
    });
  });

  describe('regression', () => {
    it('keeps GET /doctors rating sort and public detail safe', async () => {
      const low = await makeDoctor({ online: false });
      const high = await makeDoctor({ online: false });
      const lowCall = await completedCall({ doctor: low });
      const highCall = await completedCall({ doctor: high });
      await rate(lowCall.patient.auth, lowCall.call._id, { stars: 2 });
      await rate(highCall.patient.auth, highCall.call._id, { stars: 5 });

      const list = await request(app).get('/api/v1/doctors').query({ limit: 50 });
      expect(list.status).toBe(200);
      const ids = (list.body.data as Array<{ id: string }>).map((d) => d.id);
      expect(ids.indexOf(String(high.doctor._id))).toBeLessThan(ids.indexOf(String(low.doctor._id)));

      const detail = await request(app).get(`/api/v1/doctors/${high.doctor._id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.data).toMatchObject({ ratingAvg: 5, ratingCount: 1 });
      expect(JSON.stringify(detail.body)).not.toMatch(/"pan"/);
    });
  });
});
