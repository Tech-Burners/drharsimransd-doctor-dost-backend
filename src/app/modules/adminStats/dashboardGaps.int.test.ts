// Dashboard gaps 6 (stats), 7 (ratings with names and a doctor filter) and 9 (one doctor).
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, NOON_IST, removeDoubles } from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Call } from '../call/call.model';
import { Rating } from '../rating/rating.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { RateRequest } from '../rateRequest/rateRequest.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { WithdrawalRequest } from '../withdrawalRequest/withdrawalRequest.model';
import { adminStatsService } from './adminStats.service';

const HOUR = 3600 * 1000;

describe('admin dashboard gaps 6, 7, 9', () => {
  useTestDb();
  beforeEach(() => installDoubles());
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({ name: 'Admin', email: `gap-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
  };

  /** A finished call written straight to the collection: the stats only read its final fields. */
  const endedCall = (o: { doctorId: unknown; patientId: unknown; endedAt: Date; gross: number; commission: number; mode: 'commission' | 'retainer'; free?: boolean }) =>
    Call.collection.insertOne({ agoraChannelName: `ch-${Math.random()}`,
      doctorId: o.doctorId, patientId: o.patientId, status: 'completed', endedAt: o.endedAt, createdAt: o.endedAt,
      grossPaise: o.gross, commissionPaise: o.commission, netPaise: o.gross - o.commission,
      payoutModeSnapshot: o.mode, isFreeShortCall: !!o.free,
    });

  // ------------------------------------------------------------------- gap 6
  it('GET /admin/stats/earnings: sums by call end date (IST days), split by the call\'s payout mode', async () => {
    const p = await makePatient(0);
    const d = await makeDoctor({ online: false });
    const day = new Date('2026-12-10T06:30:00Z'); // 12:00 IST on 10 Dec
    await endedCall({ doctorId: d.doctor._id, patientId: p.user._id, endedAt: day, gross: 1000, commission: 200, mode: 'commission' });
    await endedCall({ doctorId: d.doctor._id, patientId: p.user._id, endedAt: day, gross: 500, commission: 100, mode: 'retainer' });
    await endedCall({ doctorId: d.doctor._id, patientId: p.user._id, endedAt: day, gross: 0, commission: 0, mode: 'commission', free: true });
    // 23:59 IST on 11 Dec is still the 11th; 00:01 IST on 12 Dec is not.
    await endedCall({ doctorId: d.doctor._id, patientId: p.user._id, endedAt: new Date('2026-12-11T18:29:00Z'), gross: 300, commission: 60, mode: 'commission' });
    await endedCall({ doctorId: d.doctor._id, patientId: p.user._id, endedAt: new Date('2026-12-11T18:31:00Z'), gross: 9999, commission: 1, mode: 'commission' });
    await WalletLedger.collection.insertOne({ userId: p.user._id, type: 'refund', direction: 'credit', amountPaise: 300, createdAt: day });
    await WithdrawalRequest.collection.insertOne({ doctorId: d.doctor._id, status: 'paid', amountPaise: 700, decidedAt: day, requestedAt: day });

    const auth = await adminAuth();
    const res = await request(app).get('/api/v1/admin/stats/earnings').query({ from: '2026-12-10', to: '2026-12-11' }).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      calls: { total: 4, billed: 3, freeShortCalls: 1 },
      grossRevenuePaise: 1800,
      commissionMode: { calls: 3, grossPaise: 1300, commissionPaise: 260, doctorNetPaise: 1040 },
      retainerMode: { calls: 1, grossPaise: 500 },
      platformSharePaise: 760,
      refunds: { count: 1, totalPaise: 300 },
      withdrawalsPaid: { count: 1, totalPaise: 700 },
    });
    expect((await request(app).get('/api/v1/admin/stats/earnings').set(auth)).body.data.calls.total).toBe(5);
    expect((await request(app).get('/api/v1/admin/stats/earnings').query({ from: '2026-12-12', to: '2026-12-10' }).set(auth)).status).toBe(400);
    expect((await request(app).get('/api/v1/admin/stats/earnings').query({ from: '10-12-2026' }).set(auth)).status).toBe(400);
  });

  it('GET /admin/stats/overview: counts and pending badges; admins only', async () => {
    const d1 = await makeDoctor({ online: false });
    const d2 = await makeDoctor({ online: false, approved: false });
    await makePatient(0);
    await makePatient(0);
    await DoctorVerification.create({ doctorId: d2.doctor._id, certificatePath: 'doctor-documents/x/c.pdf', attemptNo: 1, status: 'pending', submittedAt: new Date(NOON_IST.getTime() - 50 * HOUR) });
    await RateRequest.create({ doctorId: d1.doctor._id, requestedDayPaise: 2000, requestedNightPaise: 3000, status: 'pending' });
    await WithdrawalRequest.collection.insertOne({ doctorId: d1.doctor._id, status: 'pending', amountPaise: 10000, requestedAt: NOON_IST });
    await Call.collection.insertOne({ agoraChannelName: `ch-${Math.random()}`, doctorId: d1.doctor._id, status: 'completed', createdAt: NOON_IST });
    await Call.collection.insertOne({ agoraChannelName: `ch-${Math.random()}`, doctorId: d1.doctor._id, status: 'ringing', createdAt: NOON_IST });

    const o = await adminStatsService.overview(NOON_IST);
    expect(o).toMatchObject({
      doctors: { total: 2 },
      patients: { total: 2 },
      verifications: { pending: 1, pendingOver48h: 1 },
      callsToday: { total: 2, ended: 1 },
      pending: { verifications: 1, withdrawals: 1, rateRequests: 1 },
    });
    expect((await request(app).get('/api/v1/admin/stats/overview').set(await adminAuth())).status).toBe(200);
    expect((await request(app).get('/api/v1/admin/stats/overview').set(d1.auth)).status).toBe(403);
  });

  // ------------------------------------------------------------------- gap 7
  it('GET /admin/ratings: patient and doctor names, doctorId / hidden / stars filters', async () => {
    const p = await makePatient(0);
    const a = await makeDoctor({ online: false });
    const b = await makeDoctor({ online: false });
    const rate = (doctorId: unknown, stars: number, extra: object = {}) =>
      Rating.create({ callId: new mongoose.Types.ObjectId(), patientId: p.user._id, doctorId, stars, comment: 'ok', ...extra });
    await rate(a.doctor._id, 5);
    await rate(a.doctor._id, 2, { hiddenAt: new Date(), hiddenReason: 'abusive', hiddenBy: p.user._id });
    await rate(b.doctor._id, 4);

    const auth = await adminAuth();
    const list = (q: Record<string, string> = {}) => request(app).get('/api/v1/admin/ratings').query(q).set(auth);
    const all = await list();
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(3);
    expect(all.body.data[0]).toMatchObject({ patient: { id: String(p.user._id), name: p.user.name } });
    const forA = await list({ doctorId: String(a.doctor._id) });
    expect(forA.body.meta.total).toBe(2);
    expect(forA.body.data.every((r: { doctor: { name: string } }) => r.doctor.name === a.user.name)).toBe(true);
    expect((await list({ doctorId: String(a.doctor._id), hidden: 'true' })).body.data).toHaveLength(1);
    expect((await list({ hidden: 'false' })).body.meta.total).toBe(2);
    expect((await list({ stars: '4' })).body.data[0].doctor.id).toBe(String(b.doctor._id));
    expect((await list({ doctorId: 'nope' })).status).toBe(400);
  });

  // ------------------------------------------------------------------- gap 9
  it('GET /admin/doctors/:id: one doctor with rates, verification, documents; /usage still routes', async () => {
    const d = await makeDoctor({ online: false });
    await RateRequest.create({ doctorId: d.doctor._id, requestedDayPaise: 2200, requestedNightPaise: 3200, status: 'pending' });
    await DoctorVerification.create({ doctorId: d.doctor._id, certificatePath: '/uploads/profile/c.pdf', attemptNo: 1, status: 'approved', submittedAt: new Date(), reviewedAt: new Date() });
    const auth = await adminAuth();

    const res = await request(app).get(`/api/v1/admin/doctors/${d.doctor._id}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: String(d.doctor._id),
      userId: String(d.user._id),
      email: d.user.email,
      rates: { approved: true, pendingRequest: { requested: { consultationRateDayPaise: 2200 } } },
      verification: { attemptNo: 1, status: 'approved' },
      callsEnded: 0,
      profile: { certificateUrl: null },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password|"pan"/);

    expect((await request(app).get('/api/v1/admin/doctors/usage').set(auth)).status).toBe(200);
    expect((await request(app).get(`/api/v1/admin/doctors/${new mongoose.Types.ObjectId()}`).set(auth)).status).toBe(404);
    expect((await request(app).get(`/api/v1/admin/doctors/${d.doctor._id}`).set(d.auth)).status).toBe(403);
  });
});
