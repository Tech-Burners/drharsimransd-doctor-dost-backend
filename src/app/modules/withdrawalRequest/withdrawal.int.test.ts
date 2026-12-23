// INTEGRATION tests (real replica set): doctor earnings, withdrawal requests and the admin decision.
// Nothing in the money path is mocked. Earnings are inserted directly with the shape Phase 6 writes.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, makeDoctor, makePatient, makeSettings, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { DoctorLedgerAdjustment } from '../doctorLedgerAdjustment/doctorLedgerAdjustment.model';
import { WithdrawalRequest } from './withdrawalRequest.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { recoveryService } from '../doctorEarning/recovery.service';
import { refundService } from '../refund/refund.service';
import { walletService } from '../wallet/wallet.service';
import { runInTransaction } from '../../../shared/transaction';
import { Call } from '../call/call.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { IdempotencyKey } from '../idempotencyKey/idempotencyKey.model';
import { hashRequest } from '../../middleware/requireIdempotency';
import { withdrawalService } from './withdrawal.service';
import { User } from '../user/user.model';
import { issueTokenPair } from '../auth/auth.tokens';
import { WALLET_LEDGER_DIRECTION as DIR, WALLET_LEDGER_TYPE as TYPE } from '../wallet/walletLedger.constants';

describe('Phase 7: earnings and withdrawals', () => {
  useTestDb();
  beforeEach(() => {
    installDoubles();
  });
  afterAll(removeDoubles);

  // ------------------------------------------------------------------ fixtures
  const payoutDoctor = async (opts: Parameters<typeof makeDoctor>[0] & { preferred?: 'bank' | 'upi' | null; bank?: boolean; upi?: boolean } = {}) => {
    await makeSettings();
    const doc = await makeDoctor({ ...opts, online: false });
    await Doctor.updateOne(
      { _id: doc.doctor._id },
      {
        preferredPayout: opts.preferred === undefined ? 'bank' : opts.preferred,
        ...(opts.bank === false ? {} : { bankAccountName: 'Asha Rao', bankAccountNumber: '123456789012', bankName: 'SBI', bankIfsc: 'SBIN0000123' }),
        ...(opts.upi === false ? {} : { upiId: 'asha@upi' }),
      },
    );
    return doc;
  };

  let day = 0;
  /** An earning row with the shape Phase 6 writes. net 800 -> gross 1000, commission 200. */
  const earn = async (doctorId: unknown, netPaise: number, status: 'held' | 'released' | 'forfeited' | 'withdrawn' = 'released') => {
    day += 1;
    const commissionPaise = Math.round(netPaise / 4);
    return DoctorEarning.create({
      callId: new mongoose.Types.ObjectId(), doctorId, grossPaise: netPaise + commissionPaise, commissionPaise, netPaise, status,
      heldAt: new Date(Date.UTC(2026, 0, day)), // oldest first, deterministically
      ...(status === 'released' || status === 'withdrawn' ? { releasedAt: new Date(Date.UTC(2026, 0, day, 1)) } : {}),
      ...(status === 'forfeited' ? { forfeitedAt: new Date() } : {}),
    });
  };

  const adminAuth = async () => {
    const u = await User.create({ name: 'Admin', email: `wd-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const withdraw = (auth: Record<string, string>, body: object, key = `wd-${Math.random()}`) =>
    request(app).post('/api/v1/doctor/withdrawals').set(auth).set('Idempotency-Key', key).send(body);
  const decide = (auth: Record<string, string>, id: unknown, body: object) =>
    request(app).post(`/api/v1/admin/withdrawals/${id}/decide`).set(auth).send(body);
  const getEarning = (id: unknown) => DoctorEarning.findById(id).lean();
  const wdOf = (id: unknown) => WithdrawalRequest.findById(id).lean();

  /** Totals on an earning always equal the sum of its append-only adjustments. */
  const assertConsistent = async (earningId: unknown) => {
    const e = (await getEarning(earningId))!;
    const adj = await DoctorLedgerAdjustment.find({ earningId }).lean();
    const sum = (t: string) => adj.filter((a) => a.type === t).reduce((s, a) => s + a.amountPaise, 0);
    expect(e.recoveryPaise).toBe(sum('recovery_recorded'));
    expect(e.recoveredPaise).toBe(sum('recovery_settled') - sum('recovery_reopened'));
    expect(e.writtenOffPaise).toBe(sum('recovery_write_off'));
  };

  // ================================================================ earnings
  describe('GET /doctor/earnings', () => {
    it('summarises each status and the withdrawable sum (released AND unclaimed), and lists the earnings', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 800, 'held');
      await earn(doctor._id, 400, 'forfeited');
      await earn(doctor._id, 2000, 'released');
      await earn(doctor._id, 1000, 'released');
      await earn(doctor._id, 500, 'withdrawn');
      const res = await request(app).get('/api/v1/doctor/earnings').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.summary).toMatchObject({
        heldPaise: 800, forfeitedPaise: 400, releasedPaise: 3000, withdrawnPaise: 500, reversedPaise: 0,
        releasedUnclaimedPaise: 3000, outstandingRecoveryPaise: 0, withdrawablePaise: 3000, minWithdrawalPaise: 10000, isRetainer: false,
      });
      expect(res.body.data.earnings).toHaveLength(5);
      expect(res.body.meta).toMatchObject({ page: 1, total: 5 });
    });

    it('money already claimed by a pending request is not withdrawable again', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      expect((await withdraw(auth, { amountPaise: 12000 })).status).toBe(201);
      const s = (await request(app).get('/api/v1/doctor/earnings').set(auth)).body.data.summary;
      expect(s).toMatchObject({ releasedPaise: 24000, claimedByPendingRequestPaise: 12000, releasedUnclaimedPaise: 12000, withdrawablePaise: 12000 });
    });

    it('nets what the doctor still owes after refunds, and never goes negative', async () => {
      const { doctor, auth } = await payoutDoctor();
      await DoctorEarning.create({ callId: new mongoose.Types.ObjectId(), doctorId: doctor._id, grossPaise: 1000, commissionPaise: 200, netPaise: 800, status: 'reversed', reversedAt: new Date(), recoveryPaise: 800 });
      await earn(doctor._id, 500);
      const s = (await request(app).get('/api/v1/doctor/earnings').set(auth)).body.data.summary;
      expect(s).toMatchObject({ releasedUnclaimedPaise: 500, outstandingRecoveryPaise: 800, withdrawablePaise: 0, reversedPaise: 800 });
    });

    it('filters by status, paginates, and only shows the doctor\'s OWN earnings', async () => {
      const a = await payoutDoctor();
      const b = await payoutDoctor();
      for (let i = 0; i < 4; i += 1) await earn(a.doctor._id, 800, i % 2 ? 'held' : 'released');
      await earn(b.doctor._id, 999);
      const held = await request(app).get('/api/v1/doctor/earnings?status=held').set(a.auth);
      expect(held.body.data.earnings).toHaveLength(2);
      const page = await request(app).get('/api/v1/doctor/earnings?limit=3&page=2').set(a.auth);
      expect(page.body.data.earnings).toHaveLength(1);
      expect(page.body.meta).toMatchObject({ page: 2, limit: 3, total: 4, totalPage: 2 });
      expect((await request(app).get('/api/v1/doctor/earnings').set(b.auth)).body.data.summary.releasedPaise).toBe(999);
    });

    it('each row carries patientName, the same value the doctor\'s call history shows; \'\' when unknown', async () => {
      const { doctor, auth } = await payoutDoctor();
      const patient = await makePatient(0);
      const known = await earn(doctor._id, 800);
      await Call.collection.insertOne({ _id: known.callId, patientId: patient.user._id, doctorId: doctor._id });
      const orphan = await earn(doctor._id, 700); // no call document
      const rows = (await request(app).get('/api/v1/doctor/earnings').set(auth)).body.data.earnings;
      const byId = new Map(rows.map((r: { _id: string; patientName: string }) => [String(r._id), r.patientName]));
      expect(byId.get(String(known._id))).toBe(patient.user.name);
      expect(byId.get(String(orphan._id))).toBe('');
    });

    it('doctors only', async () => {
      const patient = await makePatient();
      expect((await request(app).get('/api/v1/doctor/earnings').set(patient.auth)).status).toBe(403);
      expect((await request(app).get('/api/v1/doctor/earnings')).status).toBe(401);
      expect((await request(app).get('/api/v1/doctor/earnings?status=bogus').set((await payoutDoctor()).auth)).status).toBe(400);
    });
  });

  // ================================================================ request
  describe('POST /doctor/withdrawals', () => {
    it('inserts the request with a destination snapshot and claims the OLDEST earnings first, in one session', async () => {
      const { doctor, auth } = await payoutDoctor();
      const oldest = await earn(doctor._id, 6000);
      const middle = await earn(doctor._id, 6000);
      const newest = await earn(doctor._id, 6000);

      const res = await withdraw(auth, { amountPaise: 12000 });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ created: true, requestedPaise: 12000, amountPaise: 12000, recoverySettledPaise: 0, earningsClaimed: 2, status: 'pending' });
      expect(res.body.data.destination).toEqual({ type: 'bank', accountName: 'Asha Rao', accountNumber: '********9012', bankName: 'SBI', ifsc: 'SBIN0000123' }); // masked for the doctor

      const wd = (await wdOf(res.body.data.withdrawalId))!;
      expect(wd).toMatchObject({ amountPaise: 12000, status: 'pending', destinationType: 'bank' });
      expect(wd.destinationSnapshot).toMatchObject({ type: 'bank', accountNumber: '123456789012' }); // full details for the admin who pays
      expect(String((await getEarning(oldest._id))!.withdrawalRequestId)).toBe(String(wd._id));
      expect(String((await getEarning(middle._id))!.withdrawalRequestId)).toBe(String(wd._id));
      expect((await getEarning(newest._id))!.withdrawalRequestId).toBeNull();
      expect((await getEarning(oldest._id))!.status).toBe('released'); // still released until the admin pays
    });

    it('the snapshot is frozen: a later profile change does not rewrite the request', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 20000);
      const res = await withdraw(auth, { amountPaise: 10000 });
      await Doctor.updateOne({ _id: doctor._id }, { bankAccountNumber: '999999999999' });
      expect((await wdOf(res.body.data.withdrawalId))!.destinationSnapshot).toMatchObject({ accountNumber: '123456789012' });
    });

    it('whole earnings are claimed, so the payout can be a little MORE than asked, never less (and says so)', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 8000);
      await earn(doctor._id, 8000);
      const res = await withdraw(auth, { amountPaise: 10000 });
      expect(res.body.data).toMatchObject({ requestedPaise: 10000, amountPaise: 16000, earningsClaimed: 2 });
    });

    it('recomputes the balance on the SERVER: more than withdrawable, below the minimum, or nothing released is refused', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 15000);
      await earn(doctor._id, 9000, 'held'); // held money is not withdrawable
      expect((await withdraw(auth, { amountPaise: 15001 })).status).toBe(400);
      expect((await withdraw(auth, { amountPaise: 9999 })).status).toBe(400); // minimum is 10000
      expect((await withdraw(auth, { amountPaise: 20000 })).status).toBe(400);
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
      expect((await withdraw(auth, { amountPaise: 15000 })).status).toBe(201);
      expect((await withdraw(auth, { amountPaise: 10000 })).status).toBe(400); // nothing left
    });

    it('rejects bad input: fractions, zero, negatives, strings, missing; and a doctor id in the body is ignored', async () => {
      const a = await payoutDoctor();
      const b = await payoutDoctor();
      await earn(a.doctor._id, 20000);
      await earn(b.doctor._id, 20000);
      for (const bad of [10000.5, 0, -10000, '10000', null, undefined]) {
        expect((await withdraw(a.auth, { amountPaise: bad })).status).toBe(400);
      }
      const res = await withdraw(a.auth, { amountPaise: 10000, doctorId: String(b.doctor._id), status: 'paid', earningIds: ['x'] });
      expect(res.status).toBe(201);
      expect(String((await wdOf(res.body.data.withdrawalId))!.doctorId)).toBe(String(a.doctor._id)); // the token subject
      expect(await DoctorEarning.countDocuments({ doctorId: b.doctor._id, withdrawalRequestId: { $ne: null } })).toBe(0);
    });

    it('uses UPI when that is the doctor\'s choice, and a body override picks bank or UPI', async () => {
      const upiDoc = await payoutDoctor({ preferred: 'upi' });
      await earn(upiDoc.doctor._id, 30000);
      await earn(upiDoc.doctor._id, 30000); // whole earnings are claimed, so the second request needs its own row
      const u =await withdraw(upiDoc.auth, { amountPaise: 10000 });
      expect(u.body.data.destination).toEqual({ type: 'upi', upiId: 'asha@upi' });
      const asBank = await withdraw(upiDoc.auth, { amountPaise: 10000, destinationType: 'bank' });
      expect(asBank.body.data.destination.type).toBe('bank');
    });

    it('refuses (422) when the chosen destination has no details on the profile, and creates nothing', async () => {
      const noBank = await payoutDoctor({ preferred: 'bank', bank: false });
      await earn(noBank.doctor._id, 20000);
      expect((await withdraw(noBank.auth, { amountPaise: 10000 })).status).toBe(422);
      const none = await payoutDoctor({ preferred: null, bank: false, upi: false });
      await earn(none.doctor._id, 20000);
      expect((await withdraw(none.auth, { amountPaise: 10000 })).status).toBe(422);
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
    });

    it('a RETAINER doctor with no commission-mode earnings gets a message (HTTP 200), not an error, and nothing is created', async () => {
      const { auth } = await payoutDoctor({ payoutMode: 'retainer' });
      const res = await withdraw(auth, { amountPaise: 10000 });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toMatchObject({ created: false, reason: 'retainer' });
      expect(res.body.message).toMatch(/retainer/i);
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
    });

    it('a RETAINER doctor can withdraw earnings from commission-mode calls (decision 52)', async () => {
      const { doctor, auth } = await payoutDoctor({ payoutMode: 'retainer' });
      await earn(doctor._id, 50000); // an earning row exists only for a commission-mode call
      const res = await withdraw(auth, { amountPaise: 10000 });
      expect(res.status).toBe(201);
      expect(res.body.data.created).toBe(true);
      expect(await WithdrawalRequest.countDocuments({ doctorId: doctor._id })).toBe(1);
    });

    it('only doctors; and the Idempotency-Key is required', async () => {
      const patient = await makePatient();
      expect((await withdraw(patient.auth, { amountPaise: 10000 })).status).toBe(403);
      expect((await request(app).post('/api/v1/doctor/withdrawals').send({ amountPaise: 10000 })).status).toBe(401);
      const { auth } = await payoutDoctor();
      expect((await request(app).post('/api/v1/doctor/withdrawals').set(auth).send({ amountPaise: 10000 })).status).toBe(400);
    });

    it('a retried POST with the same Idempotency-Key returns the FIRST response and creates no second request', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      const first = await withdraw(auth, { amountPaise: 12000 }, 'same-key');
      const retry = await withdraw(auth, { amountPaise: 12000 }, 'same-key');
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body).toEqual(first.body);
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      expect(await DoctorEarning.countDocuments({ withdrawalRequestId: { $ne: null } })).toBe(1);
      expect((await withdraw(auth, { amountPaise: 10000 }, 'same-key')).status).toBe(409); // same key, different body
    });

    it('CONCURRENCY: two simultaneous requests against ONE balance: exactly one is funded, no earning is claimed twice', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 10000);
      await earn(doctor._id, 10000);
      const results = await Promise.all([withdraw(auth, { amountPaise: 20000 }), withdraw(auth, { amountPaise: 20000 })]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 201).every((r) => r.status === 400 || r.status === 409)).toBe(true);
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      const claimed = await DoctorEarning.find({ withdrawalRequestId: { $ne: null } }).lean();
      expect(claimed).toHaveLength(2);
      expect(new Set(claimed.map((c) => String(c.withdrawalRequestId))).size).toBe(1);
    });

    it('CONCURRENCY: eight simultaneous requests can never fund more than the balance, and every row is claimed once', async () => {
      const { doctor, auth } = await payoutDoctor();
      for (let i = 0; i < 6; i += 1) await earn(doctor._id, 10000); // 60000 in six rows
      const results = await Promise.all(Array.from({ length: 8 }, () => withdraw(auth, { amountPaise: 10000 })));
      const created = results.filter((r) => r.status === 201);
      expect(created.length).toBeLessThanOrEqual(6);
      expect(created.length).toBeGreaterThanOrEqual(1);
      expect(results.some((r) => r.status >= 500)).toBe(false);
      const requests = await WithdrawalRequest.find({}).lean();
      const total = requests.reduce((s, r) => s + r.amountPaise, 0);
      expect(total).toBeLessThanOrEqual(60000);
      const claimed = await DoctorEarning.find({ withdrawalRequestId: { $ne: null } }).lean();
      expect(claimed).toHaveLength(requests.length); // one row each, no row in two requests
      expect(claimed.reduce((s, c) => s + c.netPaise, 0)).toBe(total);
      expect((await recoveryService.getWithdrawable(doctor._id)).withdrawablePaise).toBe(60000 - total);
    });

    it('is ATOMIC: a failure while claiming rolls back the request and leaves every earning unclaimed', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      const spy = jest.spyOn(DoctorEarning, 'updateOne').mockRejectedValueOnce(new Error('disk on fire') as never);
      const res = await withdraw(auth, { amountPaise: 24000 });
      spy.mockRestore();
      expect(res.status).toBe(500);
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
      expect(await DoctorEarning.countDocuments({ withdrawalRequestId: { $ne: null } })).toBe(0);
      expect((await withdraw(auth, { amountPaise: 24000 })).status).toBe(201);
    });

    it('settles the DEBT from refunded calls: withdrawable is net of it, the claim funds payout plus recovery', async () => {
      const { doctor, auth } = await payoutDoctor();
      const owed = await DoctorEarning.create({ callId: new mongoose.Types.ObjectId(), doctorId: doctor._id, grossPaise: 1250, commissionPaise: 250, netPaise: 1000, status: 'reversed', reversedAt: new Date(), recoveryPaise: 1000 });
      await DoctorLedgerAdjustment.create({ doctorId: doctor._id, earningId: owed._id, callId: owed.callId, type: 'recovery_recorded', amountPaise: 1000, idempotencyKey: `earning:${owed._id}:recovery` });
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);

      expect((await withdraw(auth, { amountPaise: 23001 })).status).toBe(400); // 24000 - 1000 owed = 23000 at most
      const res = await withdraw(auth, { amountPaise: 11000 });
      expect(res.status).toBe(201);
      // payout 11000 + recovery 1000 = 12000 funding = exactly the first earning
      expect(res.body.data).toMatchObject({ requestedPaise: 11000, amountPaise: 11000, recoverySettledPaise: 1000, earningsClaimed: 1 });

      const e = (await getEarning(owed._id))!;
      expect(e.recoveredPaise).toBe(1000);
      expect(await DoctorLedgerAdjustment.countDocuments({ earningId: owed._id, type: 'recovery_settled' })).toBe(1);
      await assertConsistent(owed._id);
      expect((await recoveryService.getWithdrawable(doctor._id)).outstandingRecoveryPaise).toBe(0);
      // and the next request is no longer reduced by that debt
      expect((await withdraw(auth, { amountPaise: 12000 })).status).toBe(201);
    });
  });

  // ======================================================== error meta.code
  describe('POST /doctor/withdrawals: meta.code on every case the app tells apart', () => {
    const expectCode = (res: request.Response, status: number, code: string, path?: string) => {
      expect(res.status).toBe(status);
      expect(res.body.meta.code).toBe(code);
      if (path !== undefined) expect(res.body.meta.errorSources[0].path).toBe(path);
    };

    it('400 below_minimum and insufficient_balance (path amountPaise); body validation stays code-less', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 15000);
      expectCode(await withdraw(auth, { amountPaise: 9999 }), 400, 'below_minimum', 'amountPaise');
      expectCode(await withdraw(auth, { amountPaise: 15001 }), 400, 'insufficient_balance', 'amountPaise');
      const invalid = await withdraw(auth, { amountPaise: 100.5 });
      expect(invalid.status).toBe(400);
      expect(invalid.body.meta.code).toBeUndefined();
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
    });

    it('422 payout_details_missing (path destinationType): bank chosen without bank details, UPI without an id, no method at all', async () => {
      const noBank = await payoutDoctor({ preferred: 'bank', bank: false });
      await earn(noBank.doctor._id, 15000);
      expectCode(await withdraw(noBank.auth, { amountPaise: 10000 }), 422, 'payout_details_missing', 'destinationType');
      const noUpi = await payoutDoctor({ preferred: 'upi', upi: false });
      await earn(noUpi.doctor._id, 15000);
      expectCode(await withdraw(noUpi.auth, { amountPaise: 10000 }), 422, 'payout_details_missing', 'destinationType');
      const none = await payoutDoctor({ preferred: null });
      await earn(none.doctor._id, 15000);
      expectCode(await withdraw(none.auth, { amountPaise: 10000 }), 422, 'payout_details_missing', 'destinationType');
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
    });

    it('409 balance_changed when the balance moves inside the request; nothing is created', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 15000);
      const spy = jest.spyOn(recoveryService, 'applyToWithdrawal').mockResolvedValueOnce(1);
      try {
        expectCode(await withdraw(auth, { amountPaise: 10000 }), 409, 'balance_changed');
      } finally {
        spy.mockRestore();
      }
      expect(await WithdrawalRequest.countDocuments({})).toBe(0);
      expect(await DoctorEarning.countDocuments({ withdrawalRequestId: { $ne: null } })).toBe(0);
    });

    it('409 idempotency_key_reused (same key, different body) and request_in_progress (same request still running)', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      expect((await withdraw(auth, { amountPaise: 12000 }, 'k-1')).status).toBe(201);
      expectCode(await withdraw(auth, { amountPaise: 10000 }, 'k-1'), 409, 'idempotency_key_reused');
      // the stored key with no response yet is a request still in flight
      await IdempotencyKey.updateOne({ key: 'k-1' }, { $unset: { statusCode: 1, responseBody: 1 } });
      expectCode(await withdraw(auth, { amountPaise: 12000 }, 'k-1'), 409, 'request_in_progress');
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
    });

    it('CONCURRENCY: the losing request carries insufficient_balance or balance_changed', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 10000);
      await earn(doctor._id, 10000);
      const results = await Promise.all([withdraw(auth, { amountPaise: 20000 }), withdraw(auth, { amountPaise: 20000 })]);
      const lost = results.filter((r) => r.status !== 201);
      expect(lost).toHaveLength(1);
      expect(
        (lost[0].status === 400 && lost[0].body.meta.code === 'insufficient_balance') ||
          (lost[0].status === 409 && lost[0].body.meta.code === 'balance_changed'),
      ).toBe(true);
    });
  });

  // ============================================ idempotency after a crash / expiry
  describe('POST /doctor/withdrawals: the key survives a crash and the 24 h expiry', () => {
    const ENDPOINT = 'POST /api/v1/doctor/withdrawals';
    const STALE = new Date(Date.now() - 6 * 60_000); // past the 5 min stale limit
    const keyDoc = (key: string) => IdempotencyKey.findOne({ key }).lean();
    /** The process died after the key was taken and before anything was answered. */
    const crashedKey = async (userId: unknown, key: string, body: object, createdAt = STALE) =>
      IdempotencyKey.create({ key, userId: String(userId), endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, body), createdAt });
    /** The process died after the transaction committed and before the key was settled. */
    const unsettle = (key: string, createdAt = STALE) =>
      IdempotencyKey.updateOne({ key }, { $unset: { statusCode: 1, responseBody: 1 }, $set: { createdAt } });
    const claimedCount = () => DoctorEarning.countDocuments({ withdrawalRequestId: { $ne: null } });

    it('the stored endpoint and hash are the ones these tests rebuild', async () => {
      const { doctor, auth, user } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await withdraw(auth, { amountPaise: 12000 }, 'probe');
      const probe = (await keyDoc('probe'))!;
      expect(String(probe.userId)).toBe(String(user._id));
      expect(probe).toMatchObject({ endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, { amountPaise: 12000 }) });
      expect(await WithdrawalRequest.findOne({}).lean()).toMatchObject({ idempotencyKey: 'probe', requestHash: hashRequest(ENDPOINT, { amountPaise: 12000 }) });
    });

    it('crash BEFORE commit: request_in_progress for 5 min, then the retry runs once', async () => {
      const { doctor, auth, user } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await crashedKey(user._id, 'k-pre', { amountPaise: 12000 }, new Date(Date.now() - 60_000));
      const early = await withdraw(auth, { amountPaise: 12000 }, 'k-pre');
      expect(early.status).toBe(409);
      expect(early.body.meta.code).toBe('request_in_progress');
      await IdempotencyKey.updateOne({ key: 'k-pre' }, { $set: { createdAt: STALE } });
      const retry = await withdraw(auth, { amountPaise: 12000 }, 'k-pre');
      expect(retry.status).toBe(201);
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      expect((await keyDoc('k-pre'))!.statusCode).toBe(201);
      expect((await withdraw(auth, { amountPaise: 12000 }, 'k-pre')).body).toEqual(retry.body);
    });

    it('crash AFTER commit: under 5 min request_in_progress; then the SAME withdrawal as 201, never a second', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      const first = await withdraw(auth, { amountPaise: 12000 }, 'k-post');
      expect(first.status).toBe(201);
      await unsettle('k-post', new Date());
      expect((await withdraw(auth, { amountPaise: 12000 }, 'k-post')).body.meta.code).toBe('request_in_progress');
      await unsettle('k-post');
      const retry = await withdraw(auth, { amountPaise: 12000 }, 'k-post');
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body.data).toMatchObject({ created: true, withdrawalId: first.body.data.withdrawalId, amountPaise: first.body.data.amountPaise, requestedPaise: 12000, earningsClaimed: 1, status: 'pending' });
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      expect(await claimedCount()).toBe(1);
    });

    it('same key after the 24 h record expired: that withdrawal with its CURRENT status; a different amount is key reuse', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      const first = await withdraw(auth, { amountPaise: 12000 }, 'k-old');
      await decide((await adminAuth()).auth, first.body.data.withdrawalId, { decision: 'paid', referenceNo: 'UTR-77' });
      await IdempotencyKey.deleteOne({ key: 'k-old' }); // the TTL index removed it
      const again = await withdraw(auth, { amountPaise: 12000 }, 'k-old');
      expect(again.status).toBe(201);
      expect(again.body.data).toMatchObject({ withdrawalId: first.body.data.withdrawalId, status: 'paid' });
      const other = await withdraw(auth, { amountPaise: 10000 }, 'k-old');
      expect(other.status).toBe(409);
      expect(other.body.meta.code).toBe('idempotency_key_reused');
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
    });

    it('same key, different amount: idempotency_key_reused while fresh, stale, or expired', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      await withdraw(auth, { amountPaise: 12000 }, 'k-diff');
      expect((await withdraw(auth, { amountPaise: 10000 }, 'k-diff')).body.meta.code).toBe('idempotency_key_reused');
      await unsettle('k-diff');
      expect((await withdraw(auth, { amountPaise: 10000 }, 'k-diff')).body.meta.code).toBe('idempotency_key_reused');
      await IdempotencyKey.deleteOne({ key: 'k-diff' });
      expect((await withdraw(auth, { amountPaise: 10000 }, 'k-diff')).body.meta.code).toBe('idempotency_key_reused');
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
    });

    it('two simultaneous retries of a stale key: one runs, one withdrawal', async () => {
      const { doctor, auth, user } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      await crashedKey(user._id, 'k-race', { amountPaise: 12000 });
      const results = await Promise.all([1, 2, 3].map(() => withdraw(auth, { amountPaise: 12000 }, 'k-race')));
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      expect(await claimedCount()).toBe(1);
      const id = String((await WithdrawalRequest.findOne({}).lean())!._id);
      for (const r of results) {
        if (r.status === 201) expect(r.body.data.withdrawalId).toBe(id);
        else expect(r.body.meta.code).toBe('request_in_progress');
      }
      expect(results.some((r) => r.status === 201)).toBe(true);
    });

    it('the unique index catches a run that slipped past the lookup: rolled back in full, the existing one returned', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      await earn(doctor._id, 12000);
      const first = await withdraw(auth, { amountPaise: 12000 }, 'k-clash');
      await unsettle('k-clash');
      // the lookup misses (as if the first run committed just after it): the retry takes over and runs
      const spy = jest.spyOn(withdrawalService, 'replayByKey').mockResolvedValueOnce(null);
      try {
        const retry = await withdraw(auth, { amountPaise: 12000 }, 'k-clash');
        expect(retry.status).toBe(201);
        expect(retry.body.data.withdrawalId).toBe(first.body.data.withdrawalId);
      } finally {
        spy.mockRestore();
      }
      expect(await WithdrawalRequest.countDocuments({})).toBe(1);
      expect(await claimedCount()).toBe(1); // the second claim was rolled back
      expect(await DoctorEarning.countDocuments({ withdrawalRequestId: first.body.data.withdrawalId })).toBe(1);
    });

    it('old requests without a key are untouched by the index; new ones work beside them', async () => {
      const { doctor, auth } = await payoutDoctor();
      const legacy = { doctorId: doctor._id, amountPaise: 10000, destinationType: 'upi', destinationSnapshot: { type: 'upi', upiId: 'a@upi' }, status: 'paid' };
      await WithdrawalRequest.collection.insertMany([{ ...legacy }, { ...legacy }]);
      await earn(doctor._id, 12000);
      expect((await withdraw(auth, { amountPaise: 12000 }, 'k-new')).status).toBe(201);
      expect(await WithdrawalRequest.countDocuments({ doctorId: doctor._id })).toBe(3);
      const idx = (await WithdrawalRequest.collection.indexes()).find((i) => i.name === 'doctor_idempotency_key');
      expect(idx).toMatchObject({ unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
    });

    it('a rejected withdrawal, then a new request with a new key: a new withdrawal; the old key still answers the rejected one', async () => {
      const { doctor, auth } = await payoutDoctor();
      await earn(doctor._id, 12000);
      const first = await withdraw(auth, { amountPaise: 12000 }, 'k-a');
      await decide((await adminAuth()).auth, first.body.data.withdrawalId, { decision: 'rejected', reason: 'Wrong IFSC' });
      const second = await withdraw(auth, { amountPaise: 12000 }, 'k-b');
      expect(second.status).toBe(201);
      expect(second.body.data.withdrawalId).not.toBe(first.body.data.withdrawalId);
      await IdempotencyKey.deleteOne({ key: 'k-a' });
      const old = await withdraw(auth, { amountPaise: 12000 }, 'k-a');
      expect(old.body.data).toMatchObject({ withdrawalId: first.body.data.withdrawalId, status: 'rejected', earningsClaimed: 0 });
      expect(await WithdrawalRequest.countDocuments({})).toBe(2);
    });
  });

  // ================================================================= own list
  describe('GET /doctor/withdrawals', () => {
    const mine = (auth: Record<string, string>, qs = '') => request(app).get(`/api/v1/doctor/withdrawals${qs}`).set(auth);
    const seedRequests = async (doctorId: unknown, n: number, statuses: string[] = []) => {
      const ids = [];
      for (let i = 0; i < n; i += 1) {
        const w = await WithdrawalRequest.create({
          doctorId, amountPaise: 10000 + i, destinationType: 'bank', status: statuses[i] ?? 'pending',
          destinationSnapshot: { type: 'bank', accountName: 'Asha Rao', accountNumber: '123456789012', bankName: 'SBI', ifsc: 'SBIN0000123' },
          requestedAt: new Date(Date.UTC(2026, 5, 1 + i)),
          ...(statuses[i] === 'paid' ? { referenceNo: `UTR-${i}`, decidedAt: new Date(Date.UTC(2026, 5, 2 + i)) } : {}),
          ...(statuses[i] === 'rejected' ? { rejectionReason: 'Wrong IFSC', decidedAt: new Date(Date.UTC(2026, 5, 2 + i)) } : {}),
        });
        ids.push(String(w._id));
      }
      return ids;
    };

    it('only the token\'s doctor: another doctor sees none of them', async () => {
      const a = await payoutDoctor();
      const b = await payoutDoctor();
      await seedRequests(a.doctor._id, 3);
      const ofB = await mine(b.auth);
      expect(ofB.status).toBe(200);
      expect(ofB.body.data).toEqual([]);
      expect(ofB.body.meta.total).toBe(0);
      expect((await mine(a.auth)).body.meta.total).toBe(3);
    });

    it('newest first, paged like the other lists, with a status filter', async () => {
      const { doctor, auth } = await payoutDoctor();
      const ids = await seedRequests(doctor._id, 5, ['paid', 'rejected', 'pending', 'pending', 'cancelled']);
      const p1 = await mine(auth, '?limit=2');
      expect(p1.body.data.map((w: { id: string }) => w.id)).toEqual([ids[4], ids[3]]);
      expect(p1.body.meta).toMatchObject({ page: 1, limit: 2, total: 5, totalPage: 3 });
      const p3 = await mine(auth, '?limit=2&page=3');
      expect(p3.body.data.map((w: { id: string }) => w.id)).toEqual([ids[0]]);
      const pending = await mine(auth, '?status=pending');
      expect(pending.body.data.map((w: { id: string }) => w.id)).toEqual([ids[3], ids[2]]);
      expect((await mine(auth, '?status=bogus')).status).toBe(400);
      expect((await mine(auth, '?limit=51')).status).toBe(400);
    });

    it('amount, status, dates, reference, reject reason, and a MASKED destination: never the full account number', async () => {
      const { doctor, auth } = await payoutDoctor();
      await seedRequests(doctor._id, 2, ['paid', 'rejected']);
      const res = await mine(auth);
      expect(JSON.stringify(res.body)).not.toContain('123456789012');
      const [rejected, paid] = res.body.data;
      expect(paid).toMatchObject({
        amountPaise: 10000, status: 'paid', referenceNo: 'UTR-0', rejectionReason: null,
        destination: { type: 'bank', accountName: 'Asha Rao', accountNumber: '********9012', bankName: 'SBI', ifsc: 'SBIN0000123' },
      });
      expect(paid.requestedAt).toBeTruthy();
      expect(paid.decidedAt).toBeTruthy();
      expect(rejected).toMatchObject({ status: 'rejected', rejectionReason: 'Wrong IFSC', referenceNo: null });
    });

    it('doctor only', async () => {
      const p = await makePatient(0);
      expect((await mine(p.auth)).status).toBe(403);
      expect((await request(app).get('/api/v1/doctor/withdrawals')).status).toBe(401);
    });
  });

  // ================================================================== admin
  describe('POST /admin/withdrawals/:id/decide', () => {
    const pending = async (nets = [12000, 12000]) => {
      const doc = await payoutDoctor();
      const rows = [];
      for (const n of nets) rows.push(await earn(doc.doctor._id, n));
      const res = await withdraw(doc.auth, { amountPaise: nets[0] });
      return { doc, rows, id: res.body.data.withdrawalId as string };
    };

    it('PAID with a reference: the funding earnings become `withdrawn`, the rest are untouched, and the doctor is told', async () => {
      const { doc, rows, id } = await pending();
      const admin = await adminAuth();
      const res = await decide(admin.auth, id, { decision: 'paid', referenceNo: 'UTR123456789' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'paid', referenceNo: 'UTR123456789', earningsUpdated: 1 });

      const wd = (await wdOf(id))!;
      expect(wd).toMatchObject({ status: 'paid', referenceNo: 'UTR123456789' });
      expect(String(wd.decidedBy)).toBe(String(admin.user._id));
      expect(wd.decidedAt).toBeTruthy();
      expect((await getEarning(rows[0]._id))!.status).toBe('withdrawn');
      expect((await getEarning(rows[1]._id))!.status).toBe('released');
      expect(await WithdrawalRequest.countDocuments({ status: 'pending' })).toBe(0);

      await outboxService.drain(outboxHandlers);
      const note = (await Notification.findOne({ userId: doc.user._id, type: 'withdrawal' }).lean())!;
      expect(note.title).toBe('Withdrawal paid');
      expect(note.body).toContain('UTR123456789');
    });

    it('REJECTED with a reason: the claim is cleared, the money is withdrawable again, and the doctor is told why', async () => {
      const { doc, rows, id } = await pending();
      const admin = await adminAuth();
      const before = (await recoveryService.getWithdrawable(doc.doctor._id)).withdrawablePaise;
      expect(before).toBe(12000);
      const res = await decide(admin.auth, id, { decision: 'rejected', reason: 'Bank details do not match' });
      expect(res.status).toBe(200);
      expect(await wdOf(id)).toMatchObject({ status: 'rejected', rejectionReason: 'Bank details do not match' });
      const first = (await getEarning(rows[0]._id))!;
      expect(first.status).toBe('released');
      expect(first.withdrawalRequestId).toBeNull();
      expect((await recoveryService.getWithdrawable(doc.doctor._id)).withdrawablePaise).toBe(24000);
      expect((await withdraw(doc.auth, { amountPaise: 24000 })).status).toBe(201); // can ask again

      await outboxService.drain(outboxHandlers);
      const note = (await Notification.findOne({ userId: doc.user._id, type: 'withdrawal' }).lean())!;
      expect(note.title).toBe('Withdrawal rejected');
      expect(note.body).toContain('Bank details do not match');
    });

    it('REJECTING a request that had settled a debt makes the debt owed AGAIN (append-only), so it cannot be escaped', async () => {
      const doc = await payoutDoctor();
      const owed = await DoctorEarning.create({ callId: new mongoose.Types.ObjectId(), doctorId: doc.doctor._id, grossPaise: 1250, commissionPaise: 250, netPaise: 1000, status: 'reversed', reversedAt: new Date(), recoveryPaise: 1000 });
      await DoctorLedgerAdjustment.create({ doctorId: doc.doctor._id, earningId: owed._id, callId: owed.callId, type: 'recovery_recorded', amountPaise: 1000, idempotencyKey: `earning:${owed._id}:recovery` });
      await earn(doc.doctor._id, 12000);
      const created = await withdraw(doc.auth, { amountPaise: 11000 });
      expect((await getEarning(owed._id))!.recoveredPaise).toBe(1000);

      const admin = await adminAuth();
      const res = await decide(admin.auth, created.body.data.withdrawalId, { decision: 'rejected', reason: 'Fraud suspected' });
      expect(res.body.data.debtReopenedPaise).toBe(1000);
      const e = (await getEarning(owed._id))!;
      expect(e.recoveredPaise).toBe(0);
      expect(e.recoveryPaise).toBe(1000); // the original obligation is intact
      expect(await DoctorLedgerAdjustment.countDocuments({ earningId: owed._id, type: 'recovery_reopened' })).toBe(1);
      expect(await DoctorLedgerAdjustment.countDocuments({ earningId: owed._id, type: 'recovery_settled' })).toBe(1); // history is kept
      await assertConsistent(owed._id);
      expect((await recoveryService.getWithdrawable(doc.doctor._id)).outstandingRecoveryPaise).toBe(1000);
    });

    it('PAYING a request that settled a debt keeps the debt settled', async () => {
      const doc = await payoutDoctor();
      const owed = await DoctorEarning.create({ callId: new mongoose.Types.ObjectId(), doctorId: doc.doctor._id, grossPaise: 1250, commissionPaise: 250, netPaise: 1000, status: 'reversed', reversedAt: new Date(), recoveryPaise: 1000 });
      await DoctorLedgerAdjustment.create({ doctorId: doc.doctor._id, earningId: owed._id, callId: owed.callId, type: 'recovery_recorded', amountPaise: 1000, idempotencyKey: `earning:${owed._id}:recovery` });
      await earn(doc.doctor._id, 12000);
      const created = await withdraw(doc.auth, { amountPaise: 11000 });
      await decide((await adminAuth()).auth, created.body.data.withdrawalId, { decision: 'paid', referenceNo: 'UTR-PAID-1' });
      expect((await getEarning(owed._id))!.recoveredPaise).toBe(1000);
      expect((await recoveryService.getWithdrawable(doc.doctor._id)).outstandingRecoveryPaise).toBe(0);
      await assertConsistent(owed._id);
    });

    it('can be decided only ONCE: a second decision is a 409 and changes nothing', async () => {
      const { rows, id } = await pending();
      const admin = await adminAuth();
      expect((await decide(admin.auth, id, { decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(200);
      const snapshot = JSON.stringify([await wdOf(id), await getEarning(rows[0]._id)]);
      expect((await decide(admin.auth, id, { decision: 'rejected', reason: 'changed my mind' })).status).toBe(409);
      expect((await decide(admin.auth, id, { decision: 'paid', referenceNo: 'UTR-2' })).status).toBe(409);
      expect(JSON.stringify([await wdOf(id), await getEarning(rows[0]._id)])).toBe(snapshot);
    });

    it('two admins deciding at the SAME moment: exactly one wins and the state is consistent', async () => {
      const { rows, id } = await pending();
      const a = await adminAuth();
      const b = await adminAuth();
      const results = await Promise.all([
        decide(a.auth, id, { decision: 'paid', referenceNo: 'UTR-RACE-1' }),
        decide(b.auth, id, { decision: 'rejected', reason: 'racing rejection' }),
      ]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(1);
      const wd = (await wdOf(id))!;
      const e = (await getEarning(rows[0]._id))!;
      if (wd.status === 'paid') expect([e.status, String(e.withdrawalRequestId)]).toEqual(['withdrawn', String(id)]);
      else expect([e.status, e.withdrawalRequestId]).toEqual(['released', null]);
      expect(await OutboxEvent.countDocuments({ type: 'withdrawal.decided_doctor_notice' })).toBe(1);
    });

    it('validates the decision: paid needs a reference, rejected needs a reason, anything else is a 400', async () => {
      const { id } = await pending();
      const admin = await adminAuth();
      expect((await decide(admin.auth, id, { decision: 'paid' })).status).toBe(400);
      expect((await decide(admin.auth, id, { decision: 'paid', referenceNo: 'x' })).status).toBe(400);
      expect((await decide(admin.auth, id, { decision: 'rejected' })).status).toBe(400);
      expect((await decide(admin.auth, id, { decision: 'rejected', reason: 'no' })).status).toBe(400);
      expect((await decide(admin.auth, id, { decision: 'maybe' })).status).toBe(400);
      expect((await decide(admin.auth, 'not-an-id', { decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(400);
      expect((await wdOf(id))!.status).toBe('pending');
    });

    it('404 for an unknown request; admin only', async () => {
      const { doc, id } = await pending();
      const admin = await adminAuth();
      expect((await decide(admin.auth, new mongoose.Types.ObjectId(), { decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(404);
      expect((await decide(doc.auth, id, { decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(403);
      expect((await decide((await makePatient()).auth, id, { decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(403);
      expect((await request(app).post(`/api/v1/admin/withdrawals/${id}/decide`).send({ decision: 'paid', referenceNo: 'UTR-1' })).status).toBe(401);
      expect((await wdOf(id))!.status).toBe('pending');
    });

    it('is ATOMIC: a failure while updating the earnings leaves the request pending', async () => {
      const { rows, id } = await pending();
      const spy = jest.spyOn(DoctorEarning, 'updateMany').mockRejectedValueOnce(new Error('disk on fire') as never);
      const res = await decide((await adminAuth()).auth, id, { decision: 'paid', referenceNo: 'UTR-ATOMIC-1' });
      spy.mockRestore();
      expect(res.status).toBe(500);
      expect((await wdOf(id))!.status).toBe('pending');
      expect((await getEarning(rows[0]._id))!.status).toBe('released');
      expect(await OutboxEvent.countDocuments({ type: 'withdrawal.decided_doctor_notice' })).toBe(0);
      expect((await decide((await adminAuth()).auth, id, { decision: 'paid', referenceNo: 'UTR-ATOMIC-1' })).status).toBe(200);
    });
  });

  describe('admin notice of a new request (dashboard gap 8)', () => {
    it('every active admin gets one in-app notice; a blocked admin none; the retainer message none', async () => {
      const a1 = await adminAuth();
      const a2 = await adminAuth();
      const blocked = await adminAuth();
      await User.updateOne({ _id: blocked.user._id }, { $set: { status: 'blocked' } });
      const d = await payoutDoctor();
      await earn(d.doctor._id, 20000);
      const res = await withdraw(d.auth, { amountPaise: 15000 });
      expect(res.status).toBe(201);

      const events = await OutboxEvent.find({ type: 'withdrawal.requested_admin_notice' }).lean();
      expect(events.map((e) => e.payload.userId).sort()).toEqual([String(a1.user._id), String(a2.user._id)].sort());
      expect(events[0].payload).toMatchObject({ withdrawalId: res.body.data.withdrawalId, doctorId: String(d.doctor._id), doctorName: d.user.name, amountPaise: res.body.data.amountPaise });

      const r = await makeDoctor({ online: false, payoutMode: 'retainer' });
      expect((await withdraw(r.auth, { amountPaise: 10000 })).body.data.created).toBe(false);
      expect(await OutboxEvent.countDocuments({ type: 'withdrawal.requested_admin_notice' })).toBe(2);
    });
  });

  describe('GET /admin/withdrawals', () => {
    it('lists the queue, pending first and oldest first, with the FULL payout details the admin needs', async () => {
      const a = await payoutDoctor();
      const b = await payoutDoctor();
      await earn(a.doctor._id, 20000);
      await earn(b.doctor._id, 20000);
      const first = await withdraw(a.auth, { amountPaise: 10000 });
      await withdraw(b.auth, { amountPaise: 10000 });
      await decide((await adminAuth()).auth, first.body.data.withdrawalId, { decision: 'paid', referenceNo: 'UTR-LIST-1' });

      const admin = await adminAuth();
      const res = await request(app).get('/api/v1/admin/withdrawals').set(admin.auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].status).toBe('pending');
      expect(res.body.data[0].destinationSnapshot.accountNumber).toBe('123456789012');
      // Whose request it is (dashboard gap 2), next to the unchanged doctorId shape.
      expect(res.body.data[0].doctor).toMatchObject({ id: String(b.doctor._id), userId: String(b.user._id), name: b.user.name, email: b.user.email });
      expect(res.body.data[0].doctorId).toMatchObject({ _id: String(b.doctor._id), userId: String(b.user._id) });
      expect(JSON.stringify(res.body)).not.toContain('password');
      expect((await request(app).get('/api/v1/admin/withdrawals?status=paid').set(admin.auth)).body.data).toHaveLength(1);
      expect((await request(app).get('/api/v1/admin/withdrawals').set(a.auth)).status).toBe(403);
      expect((await request(app).get('/api/v1/admin/withdrawals?status=bogus').set(admin.auth)).status).toBe(400);
    });
  });

  // ================================================== contract with the Phase 5 refund
  describe('a refund of a call whose earning is in a pending withdrawal', () => {
    const chargedCall = async (doctorId: unknown, netPaise: number) => {
      const patient = await makePatient(50000);
      const callId = new mongoose.Types.ObjectId();
      await Call.collection.insertOne({ _id: callId, patientId: patient.user._id, doctorId, status: 'completed', agoraChannelName: `ch-${callId}` });
      await runInTransaction((s) =>
        walletService.append(s, { userId: patient.user._id as never, type: TYPE.CALL_CHARGE, direction: DIR.DEBIT, amountPaise: netPaise + Math.round(netPaise / 4), idempotencyKey: `call:${callId}:charge`, referenceType: 'call', referenceId: callId }),
      );
      const commissionPaise = Math.round(netPaise / 4);
      await DoctorEarning.create({ callId, doctorId, grossPaise: netPaise + commissionPaise, commissionPaise, netPaise, status: 'released', heldAt: new Date(Date.UTC(2025, 0, 1)), releasedAt: new Date(Date.UTC(2025, 0, 1, 1)) });
      return { callId }; // released earliest, so a withdrawal funds itself from this earning first
    };

    it('reduces the request; if it reaches zero the request is CANCELLED and can no longer be paid', async () => {
      const doc = await payoutDoctor();
      const { callId } = await chargedCall(doc.doctor._id, 12000);
      const created = await withdraw(doc.auth, { amountPaise: 12000 });
      expect(created.body.data.amountPaise).toBe(12000);

      await refundService.refundCall({ userId: String(new mongoose.Types.ObjectId()) }, { callId: String(callId), reason: 'Poor audio quality' });
      expect(await wdOf(created.body.data.withdrawalId)).toMatchObject({ status: 'cancelled', amountPaise: 0 });
      expect((await decide((await adminAuth()).auth, created.body.data.withdrawalId, { decision: 'paid', referenceNo: 'UTR-NOPE-1' })).status).toBe(409);
      expect((await getEarning((await DoctorEarning.findOne({ callId }))!._id))!.status).toBe('reversed');
    });

    it('after the request was PAID, the refund becomes a recovery that the next withdrawal settles', async () => {
      const doc = await payoutDoctor();
      const { callId } = await chargedCall(doc.doctor._id, 12000);
      await earn(doc.doctor._id, 12000);
      await earn(doc.doctor._id, 12000);
      const created = await withdraw(doc.auth, { amountPaise: 12000 }); // funded by the OLDEST earning: the charged call's
      await decide((await adminAuth()).auth, created.body.data.withdrawalId, { decision: 'paid', referenceNo: 'UTR-PAID-2' });

      await refundService.refundCall({ userId: String(new mongoose.Types.ObjectId()) }, { callId: String(callId), reason: 'Poor audio quality' });
      const reversed = (await DoctorEarning.findOne({ callId }).lean())!;
      expect(reversed).toMatchObject({ status: 'reversed', recoveryPaise: 12000 });

      // 24000 released and unclaimed, minus the 12000 now owed
      const s = (await request(app).get('/api/v1/doctor/earnings').set(doc.auth)).body.data.summary;
      expect(s).toMatchObject({ releasedUnclaimedPaise: 24000, outstandingRecoveryPaise: 12000, withdrawablePaise: 12000 });
      const next = await withdraw(doc.auth, { amountPaise: 12000 });
      expect(next.status).toBe(201);
      expect(next.body.data.recoverySettledPaise).toBe(12000);
      await assertConsistent(reversed._id);
    });
  });

  it('fixture sanity: a rejected withdrawal releases its idempotency key row', async () => {
    const { auth } = await payoutDoctor();
    expect((await withdraw(auth, { amountPaise: 10000 }, 'poor-key')).status).toBe(400); // nothing to withdraw
    expect(await IdempotencyKey.countDocuments({ key: 'poor-key' })).toBe(0);
    expect(await PlatformSetting.countDocuments({})).toBe(1);
  });
});
