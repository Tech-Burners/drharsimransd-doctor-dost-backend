// Admin lists (Phase 9). Real replica set; Agora, FCM, queues and Redis are doubles.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk, topup,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { Wallet } from '../wallet/wallet.model';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { buildOpenApiDocument } from '../../../shared/openapi';

describe('Admin lists', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin', email: `list-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin',
    });
    return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
  };
  const get = (auth: Record<string, string> | undefined, path: string, query: Record<string, unknown> = {}) => {
    const r = request(app).get(`/api/v1/admin/${path}`).query(query);
    return auth ? r.set(auth) : r;
  };

  const PATHS = ['doctors', 'patients', 'calls', 'transactions', 'payment-orders', 'withdrawals'];

  it('admin only: 401 without a token, 403 for patients and doctors', async () => {
    const patient = await makePatient(0);
    const doctor = await makeDoctor({ online: false });
    for (const p of PATHS) {
      expect((await get(undefined, p)).status).toBe(401);
      expect((await get(patient.auth, p)).status).toBe(403);
      expect((await get(doctor.auth, p)).status).toBe(403);
    }
  });

  it('rejects bad queries with 400 (unknown key, bad enum, bad id, from after to, limit over 100)', async () => {
    const admin = await adminAuth();
    const bad: Array<[string, Record<string, unknown>]> = [
      ['doctors', { approvalStatus: 'nope' }],
      ['doctors', { isOnline: 'yes' }],
      ['doctors', { foo: 1 }],
      ['patients', { limit: 101 }],
      ['calls', { doctorId: 'x' }],
      ['calls', { from: '2026-02-01', to: '2026-01-01' }],
      ['transactions', { type: 'gift' }],
      ['payment-orders', { status: 'refunded' }],
      ['withdrawals', { doctorId: 'x' }],
      ['withdrawals', { from: '2026-02-01', to: '2026-01-01' }],
    ];
    for (const [p, q] of bad) {
      expect({ p, q, status: (await get(admin, p, q)).status }).toEqual({ p, q, status: 400 });
    }
  });

  it('every list is in the OpenAPI document', () => {
    const paths = buildOpenApiDocument().paths;
    for (const p of ['doctors', 'patients', 'calls', 'transactions', 'payment-orders', 'withdrawals']) {
      expect(paths[`/admin/${p}`]?.get).toBeDefined();
    }
  });

  it('doctors: filters, search, pagination, and no sensitive fields', async () => {
    const admin = await adminAuth();
    const a = await makeDoctor({ online: false });
    const b = await makeDoctor({ online: false, payoutMode: 'retainer' });
    const c = await makeDoctor({ online: false, approved: false });
    await Doctor.updateOne({ _id: a.doctor._id }, { $set: { isOnline: true, bankAccountNumber: '123456789012', pan: 'ABCDE1234F' } });

    const all = await get(admin, 'doctors');
    expect(all.status).toBe(200);
    expect(all.body.meta).toMatchObject({ total: 3, page: 1 });
    // newest first
    expect(all.body.data.map((r: { id: string }) => r.id)).toEqual([c, b, a].map((x) => String(x.doctor._id)));
    const row = all.body.data.find((r: { id: string }) => r.id === String(a.doctor._id));
    expect(row).toMatchObject({
      userId: String(a.user._id), name: a.user.name, email: a.user.email, approvalStatus: 'approved', payoutMode: 'commission',
      isOnline: true, consultationRateDayPaise: 1500, consultationRateNightPaise: 2500, userStatus: 'active', reviewsPublic: false,
    });
    for (const k of ['bankAccountNumber', 'pan', 'password', 'tokenVersion', 'retainerUsage']) expect(row).not.toHaveProperty(k);

    const ids = async (q: Record<string, unknown>) =>
      (await get(admin, 'doctors', q)).body.data.map((r: { id: string }) => r.id);
    expect(await ids({ payoutMode: 'retainer' })).toEqual([String(b.doctor._id)]);
    expect(await ids({ approvalStatus: 'pending' })).toEqual([String(c.doctor._id)]);
    expect(await ids({ isOnline: 'true' })).toEqual([String(a.doctor._id)]);
    expect(await ids({ q: b.user.email.toUpperCase() })).toEqual([String(b.doctor._id)]);
    expect(await ids({ q: '.*' })).toEqual([]); // regex characters are literal
    expect(await ids({ sort: 'oldest', limit: 1, page: 2 })).toEqual([String(b.doctor._id)]);
    expect((await get(admin, 'doctors', { limit: 2 })).body.meta).toMatchObject({ total: 3, totalPage: 2 });

    await Doctor.updateOne({ _id: c.doctor._id }, { $set: { isDeleted: true } });
    expect((await get(admin, 'doctors')).body.meta.total).toBe(2);
  });

  it('patients: wallet balance (display), status and search filters, no password', async () => {
    const admin = await adminAuth();
    const p1 = await makePatient(25000);
    const p2 = await makePatient(0);
    await User.updateOne({ _id: p2.user._id }, { $set: { status: 'blocked' } });

    const res = await get(admin, 'patients');
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(2);
    const r1 = res.body.data.find((r: { id: string }) => r.id === String(p1.user._id));
    expect(r1).toMatchObject({ name: p1.user.name, email: p1.user.email, status: 'active', walletBalancePaise: 25000 });
    expect(res.body.data.find((r: { id: string }) => r.id === String(p2.user._id))).toMatchObject({ walletBalancePaise: 0 });
    for (const k of ['password', 'tokenVersion']) expect(r1).not.toHaveProperty(k);
    expect((await Wallet.findOne({ userId: p1.user._id }).lean())!.balancePaise).toBe(25000);

    const blocked = await get(admin, 'patients', { status: 'blocked' });
    expect(blocked.body.data.map((r: { id: string }) => r.id)).toEqual([String(p2.user._id)]);
    const found = await get(admin, 'patients', { q: p1.user.name });
    expect(found.body.data.map((r: { id: string }) => r.id)).toEqual([String(p1.user._id)]);
  });

  it('calls: names, billing in paise, and filters', async () => {
    const admin = await adminAuth();
    const doc = await makeDoctor();
    const run = async (seconds: number) => {
      const patient = await makePatient(50000);
      const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
      const call = (await Call.findById(out.callId).lean())!;
      await talk(call, seconds);
      await callService.finalize(out.callId);
      return { patient, callId: out.callId };
    };
    const billed = await run(125);
    const free = await run(30);

    const res = await get(admin, 'calls');
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(2);
    const row = res.body.data.find((r: { id: string }) => r.id === billed.callId);
    expect(row).toMatchObject({
      status: 'completed', billedMinutes: 3, grossPaise: 4500, isFreeShortCall: false,
      patient: { id: String(billed.patient.user._id), name: billed.patient.user.name },
      doctor: { id: String(doc.doctor._id), name: doc.user.name },
    });
    for (const k of ['agoraChannelName', 'agoraUidPatient', 'agoraUidDoctor', 'recordingPath']) expect(row).not.toHaveProperty(k);

    const ids = async (q: Record<string, unknown>) => (await get(admin, 'calls', q)).body.data.map((r: { id: string }) => r.id);
    expect(await ids({ isFreeShortCall: 'true' })).toEqual([free.callId]);
    expect(await ids({ patientId: String(billed.patient.user._id) })).toEqual([billed.callId]);
    expect((await ids({ doctorId: String(doc.doctor._id) })).sort()).toEqual([billed.callId, free.callId].sort());
    expect(await ids({ doctorId: String(new mongoose.Types.ObjectId()) })).toEqual([]);
    expect(await ids({ prescriptionStatus: 'not_required' })).toEqual([free.callId]);
    expect(await ids({ from: new Date(Date.now() + 3600_000).toISOString() })).toEqual([]);
  });

  it('transactions: the ledger, filters, and totals over the whole filtered set', async () => {
    const admin = await adminAuth();
    const p1 = await makePatient(10000);
    await topup(p1.user._id, 20000);
    const p2 = await makePatient(5000);

    const res = await get(admin, 'transactions', { limit: 1 });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.meta).toMatchObject({ total: 3, totals: { creditPaise: 35000, debitPaise: 0, creditCount: 3, debitCount: 0 } });

    const mine = await get(admin, 'transactions', { userId: String(p1.user._id), sort: 'oldest' });
    expect(mine.body.data.map((r: { amountPaise: number }) => r.amountPaise)).toEqual([10000, 20000]);
    expect(mine.body.data[0]).toMatchObject({ type: 'topup', direction: 'credit', balanceAfterPaise: 10000, user: { id: String(p1.user._id), name: p1.user.name } });
    expect(mine.body.meta.totals.creditPaise).toBe(30000);
    expect((await get(admin, 'transactions', { type: 'refund' })).body.meta).toMatchObject({ total: 0, totals: { creditPaise: 0 } });
    expect((await get(admin, 'transactions', { userId: String(p2.user._id) })).body.meta.totals.creditPaise).toBe(5000);
  });

  it('payment orders: status and Razorpay id filters', async () => {
    const admin = await adminAuth();
    const p = await makePatient(0);
    const wallet = await Wallet.findOneAndUpdate({ userId: p.user._id }, { $setOnInsert: { userId: p.user._id } }, { upsert: true, new: true });
    await PaymentOrder.create([
      { userId: p.user._id, walletId: wallet!._id, amountPaise: 10000, razorpayOrderId: 'order_A', status: 'created', signatureVerified: false },
      { userId: p.user._id, walletId: wallet!._id, amountPaise: 20000, razorpayOrderId: 'order_B', razorpayPaymentId: 'pay_B', status: 'paid', signatureVerified: true, paidAt: new Date() },
    ]);
    const all = await get(admin, 'payment-orders');
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(2);
    const paid = await get(admin, 'payment-orders', { status: 'paid' });
    expect(paid.body.data).toHaveLength(1);
    expect(paid.body.data[0]).toMatchObject({ amountPaise: 20000, razorpayOrderId: 'order_B', razorpayPaymentId: 'pay_B', user: { id: String(p.user._id) } });
    expect((await get(admin, 'payment-orders', { razorpayPaymentId: 'pay_B' })).body.meta.total).toBe(1);
    expect((await get(admin, 'payment-orders', { razorpayOrderId: 'order_A' })).body.data[0]).toMatchObject({ status: 'created', razorpayPaymentId: null });
  });

  it('withdrawals: doctorId and date filters', async () => {
    const admin = await adminAuth();
    const withdrawingDoctor = async () => {
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { preferredPayout: 'upi', upiId: 'dr@upi' } });
      await DoctorEarning.create({
        callId: new mongoose.Types.ObjectId(), doctorId: doc.doctor._id, grossPaise: 15000, commissionPaise: 3000, netPaise: 12000,
        status: 'released', heldAt: new Date(Date.now() - 2 * 3600_000), releasedAt: new Date(Date.now() - 3600_000),
      });
      const res = await request(app).post('/api/v1/doctor/withdrawals').set(doc.auth).set('Idempotency-Key', `wd-${Math.random()}`).send({ amountPaise: 12000 });
      expect(res.status).toBe(201);
      return doc;
    };
    const a = await withdrawingDoctor();
    await withdrawingDoctor();

    expect((await get(admin, 'withdrawals')).body.meta.total).toBe(2);
    const mine = await get(admin, 'withdrawals', { doctorId: String(a.doctor._id) });
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(String(mine.body.data[0].doctorId._id ?? mine.body.data[0].doctorId)).toBe(String(a.doctor._id));
    expect((await get(admin, 'withdrawals', { from: new Date(Date.now() + 3600_000).toISOString() })).body.meta.total).toBe(0);
    expect((await get(admin, 'withdrawals', { to: new Date(Date.now() - 3600_000).toISOString() })).body.meta.total).toBe(0);
    expect((await get(admin, 'withdrawals', { status: 'pending', from: new Date(Date.now() - 3600_000).toISOString() })).body.meta.total).toBe(2);
  });
});
