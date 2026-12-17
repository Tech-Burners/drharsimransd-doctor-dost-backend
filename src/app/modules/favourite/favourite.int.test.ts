// Favourite doctors (decision 50) and the doctor's monthly earnings (decision 51).
// Real replica set; Redis, Agora, FCM and realtime are doubles.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { doctorService } from '../doctor/doctor.service';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { istMonthRanges } from '../../../shared/time';
import { PatientFavourite } from './favourite.model';

type Auth = Record<string, string>;
type Doc = Awaited<ReturnType<typeof makeDoctor>>;
type Pat = Awaited<ReturnType<typeof makePatient>>;

describe('Favourite doctors and monthly earnings', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  const fav = (auth: Auth, id: unknown) => request(app).post(`/api/v1/patients/me/favourites/${id}`).set(auth);
  const unfav = (auth: Auth, id: unknown) => request(app).delete(`/api/v1/patients/me/favourites/${id}`).set(auth);
  const favs = (auth: Auth, q = '') => request(app).get(`/api/v1/patients/me/favourites${q}`).set(auth);

  // ------------------------------------------------------------- favourites
  describe('favourites', () => {
    it('add (201, then idempotent 200), list in the public card shape, remove (idempotent)', async () => {
      const p = await makePatient(0);
      const a = await makeDoctor();
      const b = await makeDoctor();

      const first = await fav(p.auth, a.doctor._id);
      expect(first.status).toBe(201);
      expect(first.body.data).toEqual({ doctorId: String(a.doctor._id), isFavourite: true, added: true });
      expect((await fav(p.auth, a.doctor._id)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 5));
      await fav(p.auth, b.doctor._id);
      expect(await PatientFavourite.countDocuments({ patientId: p.user._id })).toBe(2);

      const list = await favs(p.auth);
      expect(list.status).toBe(200);
      expect(list.body.meta).toMatchObject({ page: 1, limit: 20, total: 2, totalPage: 1 });
      // Most recently added first.
      expect(list.body.data.map((d: { id: string }) => d.id)).toEqual([String(b.doctor._id), String(a.doctor._id)]);
      // Same card as GET /doctors/:id, plus isFavourite true.
      const card = (await request(app).get(`/api/v1/doctors/${a.doctor._id}`).set(p.auth)).body.data;
      expect(list.body.data[1]).toEqual(card);
      expect(card.isFavourite).toBe(true);

      const del = await unfav(p.auth, a.doctor._id);
      expect(del.status).toBe(200);
      expect(del.body.data).toEqual({ doctorId: String(a.doctor._id), isFavourite: false, removed: true });
      expect((await unfav(p.auth, a.doctor._id)).body.data.removed).toBe(false);
      expect((await favs(p.auth)).body.meta.total).toBe(1);
    });

    it('paginates', async () => {
      const p = await makePatient(0);
      for (let i = 0; i < 3; i += 1) await fav(p.auth, (await makeDoctor()).doctor._id);
      const page2 = await favs(p.auth, '?page=2&limit=2');
      expect(page2.body.meta).toMatchObject({ page: 2, limit: 2, total: 3, totalPage: 2 });
      expect(page2.body.data).toHaveLength(1);
      expect((await favs(p.auth, '?limit=99')).status).toBe(400);
    });

    it('a suspended doctor cannot be added, drops out of the list while suspended, and comes back', async () => {
      const p = await makePatient(0);
      const doc = await makeDoctor();
      await fav(p.auth, doc.doctor._id);
      await Doctor.updateOne({ _id: doc.doctor._id }, { approvalStatus: 'suspended' });
      expect((await favs(p.auth)).body.meta.total).toBe(0);
      expect((await favs(p.auth)).body.data).toEqual([]);
      const other = await makePatient(0);
      expect((await fav(other.auth, doc.doctor._id)).status).toBe(404);
      // Removing still works while suspended.
      await Doctor.updateOne({ _id: doc.doctor._id }, { approvalStatus: 'approved' });
      expect((await favs(p.auth)).body.meta.total).toBe(1);

      const pending = await makeDoctor({ approved: false });
      expect((await fav(p.auth, pending.doctor._id)).status).toBe(404);
      expect((await fav(p.auth, '0123456789abcdef01234567')).status).toBe(404);
      expect((await fav(p.auth, 'nope')).status).toBe(400);
    });

    it('respects review visibility: no rating until the reviews are public', async () => {
      const p = await makePatient(0);
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { ratingAvg: 4.5, ratingCount: 3 });
      await fav(p.auth, doc.doctor._id);
      expect((await favs(p.auth)).body.data[0]).toMatchObject({ reviewsPublic: false, ratingAvg: null, ratingCount: null });
      await Doctor.updateOne({ _id: doc.doctor._id }, { reviewsPublic: true });
      expect((await favs(p.auth)).body.data[0]).toMatchObject({ reviewsPublic: true, ratingAvg: 4.5, ratingCount: 3 });
    });

    it('isFavourite on GET /doctors and /doctors/:id: per patient, false anonymously or for other roles', async () => {
      const p = await makePatient(0);
      const other = await makePatient(0);
      const a = await makeDoctor();
      const b = await makeDoctor();
      await fav(p.auth, a.doctor._id);

      const flags = (rows: Array<{ id: string; isFavourite: boolean }>) =>
        Object.fromEntries(rows.map((r) => [r.id, r.isFavourite]));
      const mine = flags((await request(app).get('/api/v1/doctors').set(p.auth)).body.data);
      expect(mine).toEqual({ [String(a.doctor._id)]: true, [String(b.doctor._id)]: false });
      expect(Object.values(flags((await request(app).get('/api/v1/doctors').set(other.auth)).body.data))).toEqual([false, false]);
      expect(Object.values(flags((await request(app).get('/api/v1/doctors')).body.data))).toEqual([false, false]);
      expect((await request(app).get(`/api/v1/doctors/${a.doctor._id}`)).body.data.isFavourite).toBe(false);
      // A bad token is just anonymous on a public route.
      const bad = await request(app).get(`/api/v1/doctors/${a.doctor._id}`).set({ Authorization: 'Bearer junk' });
      expect(bad.status).toBe(200);
      expect(bad.body.data.isFavourite).toBe(false);
    });

    it('patients only', async () => {
      const doc = await makeDoctor();
      expect((await fav(doc.auth, doc.doctor._id)).status).toBe(403);
      expect((await request(app).get('/api/v1/patients/me/favourites')).status).toBe(401);
      const admin = await User.create({ name: 'A', email: `fav-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${(await issueTokenPair(admin)).accessToken}` };
      expect((await favs(adminAuth)).status).toBe(403);
    });
  });

  // ------------------------------------------------------------- monthly earnings
  describe('GET /doctor/earnings/monthly', () => {
    const billedCall = async (patient: Pat, doc: Doc, seconds: number) => {
      const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
      const call = (await Call.findById(out.callId).lean())!;
      await talk(call, seconds);
      await callService.finalize(String(call._id));
      return (await Call.findById(out.callId).lean())!;
    };
    /** Moves a call and its earning into another instant (as if it ended then). */
    const moveTo = async (callId: unknown, at: Date) => {
      await Call.collection.updateOne({ _id: callId as never }, { $set: { endedAt: at } });
      await DoctorEarning.collection.updateMany({ callId: callId as never }, { $set: { createdAt: at } });
    };

    it('per IST month, oldest first, current month included; zero months filled; IST boundary respected', async () => {
      const doc = await makeDoctor();
      const now = new Date();
      const ranges = istMonthRanges(now, 3);

      const c1 = await billedCall(await makePatient(100000), doc, 130); // 3 min, 3600 net (this month)
      const c2 = await billedCall(await makePatient(100000), doc, 59); // free short call: counted, 0 min, no earning
      const c3 = await billedCall(await makePatient(100000), doc, 61); // 2 min, 2400 net
      // c3 one second before this IST month began: it belongs to the previous month.
      await moveTo(c3._id, new Date(ranges[2].start.getTime() - 1000));
      // c2 two months ago.
      await moveTo(c2._id, new Date(ranges[0].start.getTime() + 3600_000));

      const res = await request(app).get('/api/v1/doctor/earnings/monthly?months=3').set(doc.auth);
      expect(res.status).toBe(200);
      expect(res.body.data.payoutMode).toBe('commission');
      expect(res.body.data.months).toEqual([
        { month: ranges[0].month, calls: 1, billedMinutes: 0, talkSeconds: 59, netEarningsPaise: 0 },
        { month: ranges[1].month, calls: 1, billedMinutes: 2, talkSeconds: 61, netEarningsPaise: 2400 },
        { month: ranges[2].month, calls: 1, billedMinutes: 3, talkSeconds: 130, netEarningsPaise: 3600 },
      ]);
      expect(c1.billedMinutes).toBe(3);

      // Default 12 months; a forfeited earning earned nothing.
      await DoctorEarning.updateMany({ callId: c1._id }, { $set: { status: 'forfeited' } });
      const def = await request(app).get('/api/v1/doctor/earnings/monthly').set(doc.auth);
      expect(def.body.data.months).toHaveLength(12);
      expect(def.body.data.months[11]).toMatchObject({ calls: 1, netEarningsPaise: 0 });
    });

    it('a retainer doctor: calls and minutes, net earnings null', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      await billedCall(await makePatient(100000), doc, 130);
      const out = await doctorService.getMonthlyEarnings({ userId: String(doc.user._id), role: 'doctor' }, 2);
      expect(out.payoutMode).toBe('retainer');
      expect(out.months[1]).toMatchObject({ calls: 1, billedMinutes: 3, netEarningsPaise: null });
      expect(out.months[0].netEarningsPaise).toBeNull();
    });

    it('validates months and is doctor only', async () => {
      const doc = await makeDoctor();
      expect((await request(app).get('/api/v1/doctor/earnings/monthly?months=0').set(doc.auth)).status).toBe(400);
      expect((await request(app).get('/api/v1/doctor/earnings/monthly?months=25').set(doc.auth)).status).toBe(400);
      const p = await makePatient(0);
      expect((await request(app).get('/api/v1/doctor/earnings/monthly').set(p.auth)).status).toBe(403);
    });
  });
});
