// Payout mode switches (decision 52): earnings follow each call's payout mode snapshot, never the
// doctor's current mode. Earnings from commission-mode calls stay visible (/doctor/me today,
// /doctor/earnings/monthly) and withdrawable after a switch to retainer; a switch never strands
// settled money. Real replica set; Redis, Agora, FCM and realtime are doubles.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from './doctor.model';
import { doctorService } from './doctor.service';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { WithdrawalRequest } from '../withdrawalRequest/withdrawalRequest.model';

type Auth = Record<string, string>;
type Doc = Awaited<ReturnType<typeof makeDoctor>>;

describe('Payout mode switch: earnings follow the call snapshot', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    setStorage(new InMemoryStorage());
    await makeSettings();
  });
  afterAll(() => {
    removeDoubles();
    setStorage(null);
  });

  const makeAdmin = async () => {
    const u = await User.create({ name: 'Admin', email: `pm-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
  };
  const setMode = (admin: Auth, doc: Doc, payoutMode: 'commission' | 'retainer') =>
    request(app).put(`/api/v1/admin/doctors/${doc.doctor._id}/payout-mode`).set(admin).send({ payoutMode });
  const asDoctor = (doc: Doc) => ({ userId: String(doc.user._id), role: 'doctor' });

  /** Starts and accepts a call (the payout mode is snapshotted here). */
  const startCall = async (doc: Doc) => {
    const patient = await makePatient(100000);
    const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
    await callService.accept(asDoctor(doc), out.callId);
    return out.callId as string;
  };
  /** Talks `seconds` and finalizes (billing and the earning row happen here). */
  const finishCall = async (callId: string, seconds: number) => {
    const call = (await Call.findById(callId).lean())!;
    await talk(call, seconds);
    await callService.finalize(callId);
    return (await Call.findById(callId).lean())!;
  };
  const submitPrescription = (doc: Doc, callId: string) =>
    request(app)
      .post(`/api/v1/calls/${callId}/prescription`)
      .set(doc.auth)
      .set('Idempotency-Key', `rx-${callId}`)
      .send({ chiefComplaint: 'Fever', advice: 'Rest', medicines: [{ name: 'Paracetamol 500', dosage: '1', frequency: 'twice a day', duration: '3 days' }] });
  const withdraw = (doc: Doc, amountPaise: number) =>
    request(app).post('/api/v1/doctor/withdrawals').set(doc.auth).set('Idempotency-Key', `wd-${Math.random()}`).send({ amountPaise });
  const thisMonth = async (doc: Doc) => (await doctorService.getMonthlyEarnings(asDoctor(doc), 1)).months[0];
  const today = async (doc: Doc) => (await doctorService.getMe(asDoctor(doc))).today;

  // 9 minutes at 1500/min = 13500 gross, 10800 net (20% commission): above the ₹100 minimum.
  const NINE_MIN = 540;
  const NET_9 = 10800;

  it('COMMISSION -> RETAINER: settled and held earnings stay visible and withdrawable; new calls earn nothing', async () => {
    const admin = await makeAdmin();
    const doc = await makeDoctor();
    await Doctor.updateOne({ _id: doc.doctor._id }, { preferredPayout: 'upi', upiId: 'asha@upi', registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });

    // A: commission call, prescription submitted before the switch (released).
    const a = await finishCall(await startCall(doc), NINE_MIN);
    expect(a.payoutModeSnapshot).toBe('commission');
    expect((await submitPrescription(doc, String(a._id))).status).toBe(201);
    // B: commission call, still held (prescription due) at the switch.
    const b = await finishCall(await startCall(doc), NINE_MIN);

    expect((await setMode(admin, doc, 'retainer')).status).toBe(200);

    // C: started in retainer mode: no earning row; counted as a call.
    const c = await finishCall(await startCall(doc), 120);
    expect(c.payoutModeSnapshot).toBe('retainer');
    expect(await DoctorEarning.countDocuments({ callId: c._id })).toBe(0);

    // Earnings from the commission-mode calls stay visible while on retainer (not null).
    expect(await today(doc)).toMatchObject({ calls: 3, earningsPaise: 2 * NET_9 });
    expect(await thisMonth(doc)).toMatchObject({ calls: 3, netEarningsPaise: 2 * NET_9 });

    // The held earning is still released by its prescription after the switch.
    expect((await submitPrescription(doc, String(b._id))).status).toBe(201);
    expect((await DoctorEarning.findOne({ callId: b._id }).lean())!.status).toBe('released');

    const summary = (await request(app).get('/api/v1/doctor/earnings').set(doc.auth)).body.data.summary;
    expect(summary).toMatchObject({ isRetainer: true, withdrawablePaise: 2 * NET_9 });

    // Withdrawable as a retainer doctor: all of it, and the admin can pay it.
    const wd = await withdraw(doc, 2 * NET_9);
    expect(wd.status).toBe(201);
    expect(wd.body.data.created).toBe(true);
    const paid = await request(app)
      .post(`/api/v1/admin/withdrawals/${wd.body.data.withdrawalId}/decide`)
      .set(admin)
      .send({ decision: 'paid', referenceNo: 'UTR-RET-1' });
    expect(paid.status).toBe(200);
    expect(await DoctorEarning.countDocuments({ doctorId: doc.doctor._id, status: 'withdrawn' })).toBe(2);

    // Nothing left from commission calls: the retainer message again, no request created.
    const again = await withdraw(doc, 10000);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ created: false, reason: 'retainer' });
    expect(await WithdrawalRequest.countDocuments({ doctorId: doc.doctor._id })).toBe(1);
  });

  it('a call started in commission mode and finished after a switch to retainer still earns (snapshot)', async () => {
    const admin = await makeAdmin();
    const doc = await makeDoctor();
    const callId = await startCall(doc);
    expect((await setMode(admin, doc, 'retainer')).status).toBe(200);
    const done = await finishCall(callId, NINE_MIN);
    expect(done.payoutModeSnapshot).toBe('commission');
    expect(await DoctorEarning.findOne({ callId }).lean()).toMatchObject({ status: 'held', netPaise: NET_9 });
    expect((await today(doc)).earningsPaise).toBe(NET_9);
  });

  it('on retainer, a period with no commission-mode earning is null; a commission doctor with none sees 0', async () => {
    const admin = await makeAdmin();
    const doc = await makeDoctor({ payoutMode: 'retainer' });
    await finishCall(await startCall(doc), 120);
    expect(await today(doc)).toMatchObject({ calls: 1, earningsPaise: null });
    expect(await thisMonth(doc)).toMatchObject({ calls: 1, netEarningsPaise: null });
    // Retainer with no commission earnings: the message, no request.
    await Doctor.updateOne({ _id: doc.doctor._id }, { preferredPayout: 'upi', upiId: 'asha@upi', registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });
    expect((await withdraw(doc, 10000)).body.data).toMatchObject({ created: false, reason: 'retainer' });

    const commission = await makeDoctor();
    expect((await today(commission)).earningsPaise).toBe(0);
    expect((await thisMonth(commission)).netEarningsPaise).toBe(0);

    // A commission-mode earning that was forfeited still makes the period a commission period: 0, not null.
    const callId = await startCall(commission);
    await finishCall(callId, NINE_MIN);
    await DoctorEarning.updateMany({ callId }, { $set: { status: 'forfeited' } });
    expect((await setMode(admin, commission, 'retainer')).status).toBe(200);
    expect((await today(commission)).earningsPaise).toBe(0);
  });

  it('RETAINER -> COMMISSION: earlier retainer calls stay without earnings, new calls earn, withdrawals open', async () => {
    const admin = await makeAdmin();
    const doc = await makeDoctor({ payoutMode: 'retainer' });
    await Doctor.updateOne({ _id: doc.doctor._id }, { preferredPayout: 'upi', upiId: 'asha@upi', registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });

    const r = await finishCall(await startCall(doc), NINE_MIN);
    expect(r.payoutModeSnapshot).toBe('retainer');
    // A retainer call started before the switch and finished after it still earns nothing.
    const ringing = await startCall(doc);

    expect((await setMode(admin, doc, 'commission')).status).toBe(200);
    const late = await finishCall(ringing, NINE_MIN);
    expect(late.payoutModeSnapshot).toBe('retainer');
    expect(await DoctorEarning.countDocuments({ doctorId: doc.doctor._id })).toBe(0);
    expect(await today(doc)).toMatchObject({ calls: 2, earningsPaise: 0 });

    const k = await finishCall(await startCall(doc), NINE_MIN);
    expect(k.payoutModeSnapshot).toBe('commission');
    expect((await submitPrescription(doc, String(k._id))).status).toBe(201);
    expect(await today(doc)).toMatchObject({ calls: 3, earningsPaise: NET_9 });
    expect(await thisMonth(doc)).toMatchObject({ calls: 3, netEarningsPaise: NET_9 });

    const wd = await withdraw(doc, NET_9);
    expect(wd.status).toBe(201);
    expect(wd.body.data.created).toBe(true);
  });
});
