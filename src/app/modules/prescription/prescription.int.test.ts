// INTEGRATION tests (real replica set): prescriptions, the reminder / expiry jobs and their sweep.
// Agora, FCM, queues, sockets and object storage are doubles; the database and every transaction are real.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import config from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import {
  Doubles, installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { Prescription } from './prescription.model';
import { prescriptionService } from './prescription.service';
import { refundService } from '../refund/refund.service';
import { WalletLedger } from '../wallet/walletLedger.model';
import { walletService } from '../wallet/wallet.service';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { IdempotencyKey } from '../idempotencyKey/idempotencyKey.model';
import { PrescriptionAccessLog } from './prescriptionAccessLog.model';
import { hashRequest } from '../../middleware/requireIdempotency';

const textOfPdf = (pdf: Buffer): string => {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>/g)) parts.push(Buffer.from(m[1], 'hex').toString('latin1'));
  return parts.join('');
};

const BODY = {
  chiefComplaint: 'Fever for three days',
  comorbidities: ['Diabetes'],
  advice: 'Rest and fluids',
  medicines: [{ name: 'Paracetamol 500', dosage: '1 tablet', frequency: 'twice a day', duration: '3 days', instructions: 'after food' }],
};

describe('Phase 7: prescriptions', () => {
  useTestDb();
  let d: Doubles;
  let storage: InMemoryStorage;
  beforeEach(() => {
    d = installDoubles();
    storage = new InMemoryStorage();
    setStorage(storage);
  });
  afterAll(() => {
    removeDoubles();
    setStorage(null);
  });

  const reload = (id: unknown) => Call.findById(id).lean();
  const actor = (u: { _id: unknown }, role = 'patient') => ({ userId: String(u._id), role });

  /** A started, accepted, talked and FINALIZED call. 120 s at 1500/min = 3000 paise, earning net 2400 held. */
  const finishedCall = async (opts: { seconds?: number; lowBalance?: boolean; doctorOpts?: Parameters<typeof makeDoctor>[0]; registration?: string | null } = {}) => {
    await makeSettings();
    const patient = await makePatient(50000);
    const doc = await makeDoctor(opts.doctorOpts);
    await Doctor.updateOne(
      { _id: doc.doctor._id },
      { registrationNumber: opts.registration === undefined ? 'TMC/12345' : opts.registration ?? '', qualification: 'MBBS, MD', medicalCouncil: 'Tripura Medical Council' },
    );
    const out = await callService.start(actor(patient.user), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
    await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
    let call = (await reload(out.callId))!;
    if (opts.lowBalance) await callService.cutOff(out.callId);
    await talk(call, opts.seconds ?? 120);
    await callService.finalize(out.callId);
    call = (await reload(out.callId))!;
    return { patient, doc, call };
  };

  const submit = (auth: Record<string, string>, callId: unknown, body: object = BODY, key = `rx-${Math.random()}`) =>
    request(app).post(`/api/v1/calls/${callId}/prescription`).set(auth).set('Idempotency-Key', key).send(body);

  const earningOf = (callId: unknown) => DoctorEarning.findOne({ callId }).lean();
  const refundRows = (callId: unknown) => WalletLedger.countDocuments({ idempotencyKey: `call:${callId}:refund` });
  const setDeadline = (callId: unknown, at: Date) => Call.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(callId)) }, { $set: { prescriptionDeadlineAt: at } });

  // ================================================================== submit
  describe('POST /calls/:id/prescription', () => {
    it('stores the prescription, marks the call submitted and RELEASES the earning, in one go', async () => {
      const { patient, doc, call } = await finishedCall();
      expect((await earningOf(call._id))!.status).toBe('held');

      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ callId: String(call._id), callEndedEarly: false, earningReleased: true });

      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(rx).toMatchObject({ chiefComplaint: 'Fever for three days', advice: 'Rest and fluids', callEndedEarly: false });
      expect(rx.medicines).toHaveLength(1);
      expect(String(rx.patientId)).toBe(String(patient.user._id));
      expect(String(rx.doctorId)).toBe(String(doc.doctor._id));

      expect(await reload(call._id)).toMatchObject({ prescriptionStatus: 'submitted' });
      expect((await reload(call._id))!.prescriptionSubmittedAt).toBeTruthy();
      const earning = (await earningOf(call._id))!;
      expect(earning.status).toBe('released');
      expect(earning.releasedAt).toBeTruthy();
      expect(earning.netPaise).toBe(2400); // unchanged

      // the two queued jobs are removed by their deterministic id (the call id)
      expect(d.jobs.removed).toEqual([String(call._id)]);
      expect(d.realtime.to(String(patient.user._id), 'prescription:submitted')).toHaveLength(1);
    });

    it('snapshots the doctor at submission, INCLUDING the legally required registration number', async () => {
      const { doc, call } = await finishedCall();
      await submit(doc.auth, call._id);
      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(rx.doctorNameSnapshot).toBe(doc.user.name);
      expect(rx.doctorQualificationSnapshot).toBe('MBBS, MD');
      expect(rx.doctorRegistrationNoSnapshot).toBe('TMC/12345');
      // a later profile change does not rewrite what was issued
      await Doctor.updateOne({ _id: doc.doctor._id }, { registrationNumber: 'CHANGED/999', qualification: 'Something else' });
      const again = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(again.doctorRegistrationNoSnapshot).toBe('TMC/12345');
    });

    it('stores a real PDF under an object KEY (not a URL) and prints the registration number in it', async () => {
      const { doc, call } = await finishedCall();
      await submit(doc.auth, call._id);
      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(rx.pdfObjectKey).toMatch(new RegExp(`^prescriptions/${call._id}/[0-9a-f-]{36}\\.pdf$`));
      expect(rx.pdfObjectKey).not.toMatch(/^https?:/);
      const obj = storage.objects.get(rx.pdfObjectKey)!;
      expect(obj.contentType).toBe('application/pdf');
      expect(obj.body.subarray(0, 5).toString()).toBe('%PDF-');
      expect(textOfPdf(obj.body)).toContain('TMC/12345');
      expect(storage.objects.size).toBe(1);
    });

    it('callEndedEarly is set by the SERVER from Call.endReason, and the PDF says so; the doctor cannot set it', async () => {
      const early = await finishedCall({ lowBalance: true });
      expect((await reload(early.call._id))).toMatchObject({ status: 'ended_low_balance', endReason: 'low_balance' });
      // the doctor tries to claim the opposite; it is ignored
      expect((await submit(early.doc.auth, early.call._id, { ...BODY, callEndedEarly: false })).status).toBe(201);
      const rx = (await Prescription.findOne({ callId: early.call._id }).lean())!;
      expect(rx.callEndedEarly).toBe(true);
      expect(textOfPdf(storage.objects.get(rx.pdfObjectKey)!.body)).toContain('ended early');

      d.redis.advance(60);
      const normal = await finishedCall();
      await submit(normal.doc.auth, normal.call._id, { ...BODY, callEndedEarly: true });
      const rx2 = (await Prescription.findOne({ callId: normal.call._id }).lean())!;
      expect(rx2.callEndedEarly).toBe(false);
      expect(textOfPdf(storage.objects.get(rx2.pdfObjectKey)!.body)).not.toContain('ended early');
    });

    it('ignores any doctor, patient or snapshot fields in the body', async () => {
      const { doc, call } = await finishedCall();
      const stranger = await makeDoctor();
      await submit(doc.auth, call._id, {
        ...BODY, doctorId: String(stranger.doctor._id), patientId: String(stranger.user._id),
        doctorNameSnapshot: 'Dr. Forged', doctorRegistrationNoSnapshot: 'FORGED/1', pdfObjectKey: 'evil/key.pdf',
      });
      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(String(rx.doctorId)).toBe(String(doc.doctor._id));
      expect(rx.doctorNameSnapshot).toBe(doc.user.name);
      expect(rx.doctorRegistrationNoSnapshot).toBe('TMC/12345');
      expect(rx.pdfObjectKey).toMatch(/^prescriptions\//);
    });

    it('is REJECTED on a free call (prescriptionStatus not_required): nothing is stored', async () => {
      const { doc, call } = await finishedCall({ seconds: 30 }); // first short call to this doctor: free
      expect((await reload(call._id))!.prescriptionStatus).toBe('not_required');
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/no prescription is required/i);
      expect(res.body.meta.code).toBe('not_allowed');
      expect(await Prescription.countDocuments({})).toBe(0);
      expect(storage.objects.size).toBe(0);
    });

    it('a prescription submitted one second AFTER the deadline is rejected, and the earning stays held', async () => {
      const { doc, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() - 1000));
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/window.*closed/i);
      expect(res.body.meta.code).toBe('deadline_passed');
      expect(await Prescription.countDocuments({})).toBe(0);
      expect((await earningOf(call._id))!.status).toBe('held');
      expect(storage.objects.size).toBe(0);
    });

    it('one second BEFORE the deadline is accepted', async () => {
      const { doc, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() + 3000));
      expect((await submit(doc.auth, call._id)).status).toBe(201);
    });

    it('cannot be submitted twice; four simultaneous submits create exactly one prescription and one stored PDF', async () => {
      const { doc, call } = await finishedCall();
      const results = await Promise.all(Array.from({ length: 4 }, () => submit(doc.auth, call._id)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(3);
      for (const r of results.filter((x) => x.status === 409)) expect(r.body.meta.code).toBe('already_submitted');
      expect((await submit(doc.auth, call._id)).body.meta.code).toBe('already_submitted'); // and a later one
      expect(await Prescription.countDocuments({ callId: call._id })).toBe(1);
      expect(storage.objects.size).toBe(1); // the losers deleted their own objects only
      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(storage.objects.has(rx.pdfObjectKey)).toBe(true); // and the winner's PDF is still there
      expect((await earningOf(call._id))!.status).toBe('released');
      expect(await DoctorEarning.countDocuments({ callId: call._id })).toBe(1);
    });

    it('only the call\'s own doctor: another doctor gets 404, a patient 403, nobody 401', async () => {
      const { patient, doc, call } = await finishedCall();
      const other = await makeDoctor();
      expect((await submit(other.auth, call._id)).status).toBe(404);
      expect((await submit(patient.auth, call._id)).status).toBe(403);
      expect((await request(app).post(`/api/v1/calls/${call._id}/prescription`).set('Idempotency-Key', 'k').send(BODY)).status).toBe(401);
      expect(await Prescription.countDocuments({})).toBe(0);
      expect((await submit(doc.auth, call._id)).status).toBe(201);
    });

    it('a call that has not ended cannot be prescribed (ringing / active are `pending` by default)', async () => {
      await makeSettings();
      const patient = await makePatient();
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { registrationNumber: 'TMC/1' });
      const out = await callService.start(actor(patient.user), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      expect((await submit(doc.auth, out.callId)).status).toBe(409); // ringing
      await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
      const res = await submit(doc.auth, out.callId);
      expect(res.status).toBe(409); // active
      expect(res.body.message).toMatch(/not ended/i);
      expect(res.body.meta.code).toBe('not_allowed');
    });

    it('refuses without a registration number on file (422) and stores nothing', async () => {
      const { doc, call } = await finishedCall({ registration: null });
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(422);
      expect(res.body.message).toMatch(/registration number/i);
      expect(res.body.meta.code).toBeUndefined();
      expect(await Prescription.countDocuments({})).toBe(0);
      expect(storage.objects.size).toBe(0);
      expect((await earningOf(call._id))!.status).toBe('held');
    });

    it('a refunded call (admin refund) can no longer be prescribed', async () => {
      const { doc, call } = await finishedCall();
      await refundService.refundCall({ userId: String(new mongoose.Types.ObjectId()) }, { callId: String(call._id), reason: 'Poor audio quality' });
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('not_allowed');
      expect(await Prescription.countDocuments({})).toBe(0);
      expect(storage.objects.size).toBe(0);
      expect((await earningOf(call._id))!.status).toBe('forfeited'); // the refund's result, not undone
    });

    it('an expired call can no longer be prescribed', async () => {
      const { doc, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() - 5000));
      await prescriptionService.expire(String(call._id));
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('deadline_passed');
      expect(await Prescription.countDocuments({})).toBe(0);
    });

    it('refuses text the PDF font cannot print (422 unsupported_script, the field in the path) and stores nothing', async () => {
      const { doc, call } = await finishedCall();
      const cases: Array<[object, string]> = [
        [{ ...BODY, chiefComplaint: 'জ্বর তিন দিন' }, 'chiefComplaint'], // Bengali
        [{ ...BODY, comorbidities: ['Diabetes', 'मधुमेह'] }, 'comorbidities.1'], // Hindi
        [{ ...BODY, medicines: [BODY.medicines[0], { name: 'Pan 40', instructions: 'খাওয়ার আগে' }] }, 'medicines.1.instructions'],
        [{ ...BODY, advice: 'Rest 🙂' }, 'advice'], // emoji
      ];
      for (const [body, path] of cases) {
        const res = await submit(doc.auth, call._id, body);
        expect(res.status).toBe(422);
        expect(res.body.meta.code).toBe('unsupported_script');
        expect(res.body.meta.errorSources[0].path).toBe(path);
      }
      expect(await Prescription.countDocuments({})).toBe(0);
      expect(storage.objects.size).toBe(0);
      expect((await earningOf(call._id))!.status).toBe('held');
    });

    it('accepts English with Latin-1 / typographic punctuation, Windows line endings and tabs', async () => {
      const { doc, call } = await finishedCall();
      const res = await submit(doc.auth, call._id, {
        ...BODY,
        advice: 'Rest \u2013 drink fluids \u201cdaily\u201d.\r\nTemp \u00b0C, caf\u00e9 \u20ac5\tok',
      });
      expect(res.status).toBe(201);
      const rx = (await Prescription.findOne({ callId: call._id }).lean())!;
      expect(rx.advice).toBe('Rest \u2013 drink fluids \u201cdaily\u201d.\nTemp \u00b0C, caf\u00e9 \u20ac5 ok');
    });

    it('validates the body: empty, too many medicines, and an unnamed medicine are 400', async () => {
      const { doc, call } = await finishedCall();
      expect((await submit(doc.auth, call._id, {})).status).toBe(400);
      expect((await submit(doc.auth, call._id, { medicines: Array.from({ length: 31 }, () => ({ name: 'x' })) })).status).toBe(400);
      expect((await submit(doc.auth, call._id, { medicines: [{ dosage: '1' }] })).status).toBe(400);
      expect((await submit(doc.auth, 'not-an-id')).status).toBe(400);
      expect(await Prescription.countDocuments({})).toBe(0);
      expect((await submit(doc.auth, call._id, { advice: 'Rest' })).status).toBe(201); // advice alone is enough
    });

    it('if object storage is down: 503, and NOTHING changes (no prescription, earning still held)', async () => {
      const { doc, call } = await finishedCall();
      storage.failPut = true;
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(503);
      expect(await Prescription.countDocuments({})).toBe(0);
      expect((await earningOf(call._id))!.status).toBe('held');
      expect((await reload(call._id))!.prescriptionStatus).toBe('pending');
      storage.failPut = false;
      expect((await submit(doc.auth, call._id)).status).toBe(201); // and the doctor can simply retry
    });

    it('is ATOMIC: a failure inside the session rolls back the prescription, the status and the earning, and removes the PDF', async () => {
      const { doc, call } = await finishedCall();
      const spy = jest.spyOn(DoctorEarning, 'updateOne').mockRejectedValueOnce(new Error('disk on fire') as never);
      const res = await submit(doc.auth, call._id);
      spy.mockRestore();
      expect(res.status).toBe(500);
      expect(await Prescription.countDocuments({})).toBe(0);
      expect((await reload(call._id))!.prescriptionStatus).toBe('pending');
      expect((await earningOf(call._id))!.status).toBe('held');
      expect(d.jobs.removed).toHaveLength(0); // the jobs are only removed after a commit
      expect((await submit(doc.auth, call._id)).status).toBe(201); // clean retry
    });

    it('a retried POST with the same Idempotency-Key returns the first response: one prescription, one PDF', async () => {
      const { doc, call } = await finishedCall();
      const first = await submit(doc.auth, call._id, BODY, 'same-key');
      const retry = await submit(doc.auth, call._id, BODY, 'same-key');
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body).toEqual(first.body);
      expect(await Prescription.countDocuments({})).toBe(1);
      expect(storage.objects.size).toBe(1);
      expect((await submit(doc.auth, call._id, { advice: 'different' }, 'same-key')).status).toBe(409); // same key, other body
      expect((await request(app).post(`/api/v1/calls/${call._id}/prescription`).set(doc.auth).send(BODY)).status).toBe(400); // no key
    });

    it('a RETAINER doctor (no earning row) can still submit; the call becomes submitted', async () => {
      const { doc, call } = await finishedCall({ doctorOpts: { payoutMode: 'retainer' } });
      expect(await earningOf(call._id)).toBeNull();
      const res = await submit(doc.auth, call._id);
      expect(res.status).toBe(201);
      expect(res.body.data.earningReleased).toBe(false);
      expect((await reload(call._id))!.prescriptionStatus).toBe('submitted');
    });

    it('a lost job-removal does not fail the submission (Redis down after the commit)', async () => {
      const { doc, call } = await finishedCall();
      d.jobs.fail = true;
      expect((await submit(doc.auth, call._id)).status).toBe(201);
    });
  });

  // ============================================ idempotency after a crash / expiry
  describe('POST /calls/:id/prescription: the key survives a crash and the 24 h expiry', () => {
    const ENDPOINT = 'POST /api/v1/calls/:id/prescription';
    const STALE = () => new Date(Date.now() - 6 * 60_000); // past the 5 min stale limit
    const keyDoc = (key: string) => IdempotencyKey.findOne({ key }).lean();
    /** The process died after the key was taken and before anything was answered. */
    const crashedKey = (userId: unknown, key: string, body: object = BODY, createdAt = STALE()) =>
      IdempotencyKey.create({ key, userId: String(userId), endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, body), createdAt });
    /** The process died after the transaction committed and before the key was settled. */
    const unsettle = (key: string, createdAt = STALE()) =>
      IdempotencyKey.updateOne({ key }, { $unset: { statusCode: 1, responseBody: 1 }, $set: { createdAt } });

    it('the stored endpoint and hash are the ones these tests rebuild', async () => {
      const { doc, call } = await finishedCall();
      expect((await submit(doc.auth, call._id, BODY, 'probe')).status).toBe(201);
      const probe = (await keyDoc('probe'))!;
      expect(String(probe.userId)).toBe(String(doc.user._id));
      expect(probe).toMatchObject({ endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, BODY) });
      expect(await Prescription.findOne({ callId: call._id }).lean()).toMatchObject({ idempotencyKey: 'probe', requestHash: hashRequest(ENDPOINT, BODY) });
    });

    it('crash BEFORE commit: request_in_progress for 5 min, then the retry submits once and releases the earning', async () => {
      const { doc, call } = await finishedCall();
      await crashedKey(doc.user._id, 'k-pre', BODY, new Date(Date.now() - 60_000));
      const early = await submit(doc.auth, call._id, BODY, 'k-pre');
      expect(early.status).toBe(409);
      expect(early.body.meta.code).toBe('request_in_progress');
      await IdempotencyKey.updateOne({ key: 'k-pre' }, { $set: { createdAt: STALE() } });
      const retry = await submit(doc.auth, call._id, BODY, 'k-pre');
      expect(retry.status).toBe(201);
      expect(retry.body.data).toMatchObject({ callId: String(call._id), earningReleased: true });
      expect(await Prescription.countDocuments({})).toBe(1);
      expect((await earningOf(call._id))!.status).toBe('released');
      expect((await keyDoc('k-pre'))!.statusCode).toBe(201);
      expect((await submit(doc.auth, call._id, BODY, 'k-pre')).body).toEqual(retry.body);
    });

    it('crash AFTER commit: under 5 min request_in_progress; then the SAME prescription as 201, never a second', async () => {
      const { doc, call } = await finishedCall();
      const first = await submit(doc.auth, call._id, BODY, 'k-post');
      expect(first.status).toBe(201);
      await unsettle('k-post', new Date());
      expect((await submit(doc.auth, call._id, BODY, 'k-post')).body.meta.code).toBe('request_in_progress');
      await unsettle('k-post');
      const retry = await submit(doc.auth, call._id, BODY, 'k-post');
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body.data).toEqual(first.body.data);
      expect(await Prescription.countDocuments({})).toBe(1);
      expect(storage.objects.size).toBe(1);
      expect(await refundRows(call._id)).toBe(0);
    });

    it('same key after the 24 h record expired: that prescription; a different body is already_submitted', async () => {
      const { doc, call } = await finishedCall();
      const first = await submit(doc.auth, call._id, BODY, 'k-old');
      await IdempotencyKey.deleteOne({ key: 'k-old' }); // the TTL index removed it
      const again = await submit(doc.auth, call._id, BODY, 'k-old');
      expect(again.status).toBe(201);
      expect(again.body.data).toEqual(first.body.data);
      await IdempotencyKey.deleteOne({ key: 'k-old' });
      const other = await submit(doc.auth, call._id, { ...BODY, advice: 'different' }, 'k-old');
      expect(other.status).toBe(409);
      expect(other.body.meta.code).toBe('already_submitted');
      // a stale in-flight record with a different key: the call's prescription is not this request's
      await crashedKey(doc.user._id, 'k-else');
      expect((await submit(doc.auth, call._id, BODY, 'k-else')).body.meta.code).toBe('already_submitted');
      expect(await Prescription.countDocuments({})).toBe(1);
    });

    it('two simultaneous retries of a stale key: one runs, one prescription, one PDF', async () => {
      const { doc, call } = await finishedCall();
      await crashedKey(doc.user._id, 'k-race');
      const results = await Promise.all([1, 2, 3].map(() => submit(doc.auth, call._id, BODY, 'k-race')));
      expect(await Prescription.countDocuments({})).toBe(1);
      expect(storage.objects.size).toBe(1);
      const id = String((await Prescription.findOne({}).lean())!._id);
      for (const r of results) {
        if (r.status === 201) expect(r.body.data.prescriptionId).toBe(id);
        else expect(r.body.meta.code).toBe('request_in_progress');
      }
      expect(results.some((r) => r.status === 201)).toBe(true);
      expect((await earningOf(call._id))!.status).toBe('released');
    });

    it('a run that slipped past the lookup meets already_submitted: its PDF removed, the existing prescription returned', async () => {
      const { doc, call } = await finishedCall();
      const first = await submit(doc.auth, call._id, BODY, 'k-clash');
      await unsettle('k-clash');
      const spy = jest.spyOn(prescriptionService, 'replayByCall').mockResolvedValueOnce(null);
      const retry = await submit(doc.auth, call._id, BODY, 'k-clash');
      spy.mockRestore();
      expect(retry.status).toBe(201);
      expect(retry.body.data).toEqual(first.body.data);
      expect(await Prescription.countDocuments({})).toBe(1);
      expect(storage.objects.size).toBe(1);
    });

    it('retry AFTER the 2 h deadline: committed -> that prescription (201); not committed -> deadline_passed, earning still held', async () => {
      const committed = await finishedCall();
      const first = await submit(committed.doc.auth, committed.call._id, BODY, 'k-late');
      await unsettle('k-late');
      await setDeadline(committed.call._id, new Date(Date.now() - 1000));
      const late = await submit(committed.doc.auth, committed.call._id, BODY, 'k-late');
      expect(late.status).toBe(201);
      expect(late.body.data).toEqual(first.body.data);
      expect((await earningOf(committed.call._id))!.status).toBe('released');

      const lost = await finishedCall();
      await crashedKey(lost.doc.user._id, 'k-lost');
      await setDeadline(lost.call._id, new Date(Date.now() - 1000));
      const res = await submit(lost.doc.auth, lost.call._id, BODY, 'k-lost');
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('deadline_passed');
      expect(await Prescription.countDocuments({ callId: lost.call._id })).toBe(0);
      expect((await earningOf(lost.call._id))!.status).toBe('held');
      expect(await keyDoc('k-lost')).toBeNull(); // released like any rejection
    });
  });

  // ==================================================================== get
  describe('GET /prescriptions/:callId', () => {
    it('returns a short-lived SIGNED url to the patient and to the doctor of that call', async () => {
      const { patient, doc, call } = await finishedCall();
      await submit(doc.auth, call._id);
      for (const auth of [patient.auth, doc.auth]) {
        const res = await request(app).get(`/api/v1/prescriptions/${call._id}`).set(auth);
        expect(res.status).toBe(200);
        expect(res.body.data.pdfUrl).toMatch(/^https:\/\/storage\.test\/prescriptions\/.+X-Signature=test/);
        expect(res.body.data.pdfUrlExpiresInSeconds).toBe(config.aws.signedUrlTtlSeconds);
        expect(res.body.data).toMatchObject({ callEndedEarly: false, medicines: [{ name: 'Paracetamol 500' }] });
        expect(res.body.data.doctor).toMatchObject({ registrationNumber: 'TMC/12345', qualification: 'MBBS, MD' });
        expect(res.body.data.pdfObjectKey).toBeUndefined(); // the key itself is never exposed
      }
    });

    it('anyone else gets 404: another patient, another doctor, an admin; and before it exists', async () => {
      const { patient, doc, call } = await finishedCall();
      const otherPatient = await makePatient();
      const otherDoctor = await makeDoctor();
      const adminUser = await User.create({ name: 'A', email: 'rxadmin@example.com', password: 'Str0ng-Passw0rd', role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${(await issueTokenPair(adminUser)).accessToken}` };
      expect((await request(app).get(`/api/v1/prescriptions/${call._id}`).set(patient.auth)).status).toBe(404); // not submitted yet
      await submit(doc.auth, call._id);
      expect((await request(app).get(`/api/v1/prescriptions/${call._id}`).set(otherPatient.auth)).status).toBe(404);
      expect((await request(app).get(`/api/v1/prescriptions/${call._id}`).set(otherDoctor.auth)).status).toBe(404);
      expect((await request(app).get(`/api/v1/prescriptions/${call._id}`).set(adminAuth)).status).toBe(403);
      expect((await request(app).get(`/api/v1/prescriptions/${call._id}`)).status).toBe(401);
      expect((await request(app).get(`/api/v1/prescriptions/${new mongoose.Types.ObjectId()}`).set(patient.auth)).status).toBe(404);
    });
  });

  // ================================================================ reminder
  describe('GET /admin/prescriptions (read only, dashboard gap 5)', () => {
    it('lists without content and returns one with its content and a signed PDF url; admins only', async () => {
      const { patient, doc, call } = await finishedCall();
      await submit(doc.auth, call._id);
      const adminUser = await User.create({ name: 'A', email: 'rxadmin2@example.com', password: 'Str0ng-Passw0rd', role: 'admin' });
      const admin = { Authorization: `Bearer ${(await issueTokenPair(adminUser)).accessToken}` };

      const list = await request(app).get('/api/v1/admin/prescriptions').set(admin);
      expect(list.status).toBe(200);
      expect(list.body.meta.total).toBe(1);
      expect(list.body.data[0]).toMatchObject({
        callId: String(call._id),
        medicineCount: 1,
        doctor: { id: String(doc.doctor._id), registrationNumber: 'TMC/12345' },
        patient: { id: String(patient.user._id), name: patient.user.name },
      });
      expect(list.body.data[0].medicines).toBeUndefined();
      expect((await request(app).get('/api/v1/admin/prescriptions').query({ doctorId: String(new mongoose.Types.ObjectId()) }).set(admin)).body.data).toHaveLength(0);

      // A reason is required, and "other" needs a note; nothing is logged for a refused read.
      const path = `/api/v1/admin/prescriptions/${call._id}`;
      expect((await request(app).get(path).set(admin)).status).toBe(400);
      expect((await request(app).get(path).query({ reason: 'curiosity' }).set(admin)).status).toBe(400);
      expect((await request(app).get(path).query({ reason: 'other' }).set(admin)).status).toBe(400);
      expect(await PrescriptionAccessLog.countDocuments()).toBe(0);

      const one = await request(app).get(path).query({ reason: 'patient_complaint' }).set(admin).set('User-Agent', 'dash-test');
      expect(one.status).toBe(200);
      const logs = await PrescriptionAccessLog.find().lean();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ accessedAs: 'admin', reason: 'patient_complaint', reasonNote: '', userAgent: 'dash-test' });
      expect(String(logs[0].accessedBy)).toBe(String(adminUser._id));
      expect(String(logs[0].callId)).toBe(String(call._id));
      await expect(PrescriptionAccessLog.deleteMany({})).rejects.toThrow(/append-only/);

      const other = await request(app).get(path).query({ reason: 'other', note: ' insurer request ' }).set(admin);
      expect(other.status).toBe(200);
      expect((await PrescriptionAccessLog.findOne({ reason: 'other' }).lean())!.reasonNote).toBe('insurer request');

      expect(one.body.data).toMatchObject({ callId: String(call._id), patient: { id: String(patient.user._id) }, medicines: [{ name: 'Paracetamol 500' }] });
      expect(one.body.data.pdfUrl).toMatch(/^https:\/\/storage\.test\/prescriptions\//);
      expect(one.body.data.pdfObjectKey).toBeUndefined();

      for (const auth of [patient.auth, doc.auth]) {
        expect((await request(app).get('/api/v1/admin/prescriptions').set(auth)).status).toBe(403);
        expect((await request(app).get(path).query({ reason: 'medico_legal' }).set(auth)).status).toBe(403);
      }
      expect((await request(app).get(`/api/v1/admin/prescriptions/${new mongoose.Types.ObjectId()}`).query({ reason: 'quality_audit' }).set(admin)).status).toBe(404);
    });
  });

  describe('the 1 hour reminder', () => {
    it('reminds the doctor if the prescription is still pending: an outbox notice, a socket event, and exactly once', async () => {
      const { doc, call } = await finishedCall();
      expect(await prescriptionService.sendReminder(String(call._id))).toBe('sent');
      expect(await prescriptionService.sendReminder(String(call._id))).toBe('duplicate'); // the job ran twice
      expect(await OutboxEvent.countDocuments({ type: 'prescription.reminder' })).toBe(1);
      expect(d.realtime.to(String(doc.user._id), 'prescription:reminder')).toHaveLength(1);

      await outboxService.drain(outboxHandlers);
      const n = (await Notification.findOne({ userId: doc.user._id }).lean())!;
      expect(n.type).toBe('prescription');
      expect(n.data).toMatchObject({ kind: 'prescription_reminder', callId: String(call._id) });
      expect(d.push.sent.at(-1)!.data).toMatchObject({ type: 'prescription_reminder' });
    });

    it('does nothing once submitted, expired, free, or past the deadline (the expiry job\'s turn)', async () => {
      const a = await finishedCall();
      await submit(a.doc.auth, a.call._id);
      expect(await prescriptionService.sendReminder(String(a.call._id))).toBe('noop');

      d.redis.advance(60);
      const b = await finishedCall({ seconds: 30 }); // free
      expect(await prescriptionService.sendReminder(String(b.call._id))).toBe('noop');

      d.redis.advance(60);
      const c = await finishedCall();
      await setDeadline(c.call._id, new Date(Date.now() - 1000));
      expect(await prescriptionService.sendReminder(String(c.call._id))).toBe('noop');
      expect(await OutboxEvent.countDocuments({ type: 'prescription.reminder' })).toBe(0);
    });

    it('respects the doctor\'s notification setting but still completes', async () => {
      const { doc, call } = await finishedCall();
      const { NotificationSetting } = await import('../notificationSetting/notificationSetting.model');
      await NotificationSetting.create({ userId: doc.user._id, prescription: false });
      await prescriptionService.sendReminder(String(call._id));
      await outboxService.drain(outboxHandlers);
      expect(await Notification.countDocuments({ userId: doc.user._id })).toBe(0);
      expect(await OutboxEvent.countDocuments({ status: 'done' })).toBe(1);
      expect(d.push.sent.filter((x) => x.data.type === 'prescription_reminder')).toHaveLength(0); // no notice, so no push either
    });
  });

  // ================================================================== expiry
  describe('the 2 hour expiry', () => {
    it('refunds the patient in full, FORFEITS the earning, and expires the prescription', async () => {
      const { patient, call } = await finishedCall();
      const balanceBefore = await walletService.getBalance(patient.user._id); // 50000 - 3000
      await setDeadline(call._id, new Date(Date.now() - 1000));

      expect(await prescriptionService.expire(String(call._id))).toBe('expired');

      expect((await reload(call._id))!.prescriptionStatus).toBe('expired');
      expect((await earningOf(call._id))).toMatchObject({ status: 'forfeited', netPaise: 2400 }); // kept, not deleted
      expect(await walletService.getBalance(patient.user._id)).toBe(balanceBefore + 3000);
      expect(await refundRows(call._id)).toBe(1);
      const refund = (await WalletLedger.findOne({ idempotencyKey: `call:${call._id}:refund` }).lean())!;
      expect(refund).toMatchObject({ type: 'refund', direction: 'credit', amountPaise: 3000 });
      expect(refund.metadata).toMatchObject({ source: 'prescription_expiry' });
    });

    it('running the expiry job TWICE refunds once and changes nothing the second time', async () => {
      const { patient, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() - 1000));
      const balanceBefore = await walletService.getBalance(patient.user._id);
      expect(await prescriptionService.expire(String(call._id))).toBe('expired');
      const snapshot = JSON.stringify(await reload(call._id));
      expect(await prescriptionService.expire(String(call._id))).toBe('noop');
      expect(JSON.stringify(await reload(call._id))).toBe(snapshot);
      expect(await refundRows(call._id)).toBe(1);
      expect(await walletService.getBalance(patient.user._id)).toBe(balanceBefore + 3000);
      expect(await OutboxEvent.countDocuments({ type: { $in: ['refund.patient_notice', 'refund.doctor_notice'] } })).toBe(2);
    });

    it('five simultaneous expiry runs refund exactly once', async () => {
      const { patient, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() - 1000));
      const balanceBefore = await walletService.getBalance(patient.user._id);
      const results = await Promise.all(Array.from({ length: 5 }, () => prescriptionService.expire(String(call._id))));
      expect(results.filter((r) => r === 'expired')).toHaveLength(1);
      expect(await refundRows(call._id)).toBe(1);
      expect(await walletService.getBalance(patient.user._id)).toBe(balanceBefore + 3000);
    });

    it('does nothing before the deadline, after a submission, or for a free call', async () => {
      const a = await finishedCall();
      expect(await prescriptionService.expire(String(a.call._id))).toBe('too_early');
      expect((await reload(a.call._id))!.prescriptionStatus).toBe('pending');

      d.redis.advance(60);
      const b = await finishedCall();
      await submit(b.doc.auth, b.call._id);
      await setDeadline(b.call._id, new Date(Date.now() - 1000));
      expect(await prescriptionService.expire(String(b.call._id))).toBe('noop');
      expect((await earningOf(b.call._id))!.status).toBe('released'); // the doctor's legitimate earning is NOT reversed
      expect(await refundRows(b.call._id)).toBe(0);

      d.redis.advance(60);
      const c = await finishedCall({ seconds: 30 });
      expect(await prescriptionService.expire(String(c.call._id))).toBe('noop');
      expect(await refundRows(c.call._id)).toBe(0);
    });

    it('an admin refunded first: the expiry is a success, the prescription still converges to expired, no second refund', async () => {
      const { call } = await finishedCall();
      await refundService.refundCall({ userId: String(new mongoose.Types.ObjectId()) }, { callId: String(call._id), reason: 'Poor audio quality' });
      expect((await reload(call._id))!.prescriptionStatus).toBe('pending'); // the admin path does not touch it
      await setDeadline(call._id, new Date(Date.now() - 1000));
      expect(await prescriptionService.expire(String(call._id))).toBe('already_refunded');
      expect((await reload(call._id))!.prescriptionStatus).toBe('expired');
      expect(await refundRows(call._id)).toBe(1);
      expect((await earningOf(call._id))!.status).toBe('forfeited');
    });

    it('a retainer doctor: the patient is still refunded (there is no earning to forfeit)', async () => {
      const { patient, call } = await finishedCall({ doctorOpts: { payoutMode: 'retainer' } });
      await setDeadline(call._id, new Date(Date.now() - 1000));
      const before = await walletService.getBalance(patient.user._id);
      expect(await prescriptionService.expire(String(call._id))).toBe('expired');
      expect(await walletService.getBalance(patient.user._id)).toBe(before + 3000);
      expect((await reload(call._id))!.prescriptionStatus).toBe('expired');
    });

    it('notifies the patient and the doctor through the outbox, like any refund', async () => {
      const { patient, doc, call } = await finishedCall();
      await setDeadline(call._id, new Date(Date.now() - 1000));
      await prescriptionService.expire(String(call._id));
      await outboxService.drain(outboxHandlers);
      expect(await Notification.countDocuments({ userId: patient.user._id })).toBe(1);
      const doctorNote = (await Notification.findOne({ userId: doc.user._id }).lean())!;
      expect(doctorNote.body).toMatch(/cancelled before it was released/);
    });

    it('RACE: expiry vs a prescription submit at the same moment never leaves a released earning that is also refunded', async () => {
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const outcomes = new Set<string>();
      for (let i = 0; i < 14; i += 1) {
        d.redis.advance(60);
        const { patient, doc, call } = await finishedCall();
        const callId = String(call._id);
        const balanceBefore = await walletService.getBalance(patient.user._id);
        const doSubmit = () => prescriptionService.submit({ userId: String(doc.user._id), role: 'doctor' }, callId, BODY as never).catch((e) => e);
        const doExpire = () => refundService.refundCallForExpiry(callId);
        const [first, second] = i % 2 === 0 ? [doSubmit, doExpire] : [doExpire, doSubmit];
        await Promise.allSettled([first(), sleep(Math.random() * 8).then(second)]);

        const rx = await Prescription.countDocuments({ callId: call._id });
        const refunded = await refundRows(call._id);
        const earning = (await earningOf(call._id))!;
        const c = (await reload(call._id))!;
        if (rx === 1) {
          outcomes.add('prescribed');
          expect([refunded, earning.status, c.prescriptionStatus]).toEqual([0, 'released', 'submitted']);
          expect(await walletService.getBalance(patient.user._id)).toBe(balanceBefore);
        } else {
          outcomes.add('expired');
          expect([refunded, earning.status, c.prescriptionStatus]).toEqual([1, 'forfeited', 'expired']);
          expect(await walletService.getBalance(patient.user._id)).toBe(balanceBefore + 3000);
        }
      }
      expect(outcomes.size).toBeGreaterThan(0);
    });

    it('RACE for a retainer doctor (no earning row): the call document itself serialises them', async () => {
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 8; i += 1) {
        d.redis.advance(60);
        const { patient, doc, call } = await finishedCall({ doctorOpts: { payoutMode: 'retainer' } });
        const callId = String(call._id);
        const before = await walletService.getBalance(patient.user._id);
        const doSubmit = () => prescriptionService.submit({ userId: String(doc.user._id), role: 'doctor' }, callId, BODY as never).catch((e) => e);
        const doExpire = () => refundService.refundCallForExpiry(callId);
        const [first, second] = i % 2 === 0 ? [doSubmit, doExpire] : [doExpire, doSubmit];
        await Promise.allSettled([first(), sleep(Math.random() * 8).then(second)]);
        const rx = await Prescription.countDocuments({ callId: call._id });
        const refunded = await refundRows(call._id);
        // exactly one of the two happened
        expect(rx + refunded).toBe(1);
        expect(await walletService.getBalance(patient.user._id)).toBe(rx === 1 ? before : before + 3000);
      }
    });
  });

  // ==================================================================== sweep
  describe('the 15 minute sweep', () => {
    it('expires every overdue pending call whose job Redis lost, and leaves the rest alone', async () => {
      const overdue = await finishedCall();
      d.redis.advance(60);
      const fresh = await finishedCall(); // deadline in the future
      d.redis.advance(60);
      const submitted = await finishedCall();
      await submit(submitted.doc.auth, submitted.call._id);
      d.redis.advance(60);
      const free = await finishedCall({ seconds: 30 });
      await setDeadline(overdue.call._id, new Date(Date.now() - 60_000));
      await setDeadline(submitted.call._id, new Date(Date.now() - 60_000));

      const stats = await prescriptionService.sweep();
      expect(stats).toEqual({ expired: 1, alreadyRefunded: 0, skipped: 0, errors: 0 });
      expect((await reload(overdue.call._id))!.prescriptionStatus).toBe('expired');
      expect(await refundRows(overdue.call._id)).toBe(1);
      expect((await reload(fresh.call._id))!.prescriptionStatus).toBe('pending');
      expect((await reload(submitted.call._id))!.prescriptionStatus).toBe('submitted');
      expect(await refundRows(submitted.call._id)).toBe(0);
      expect((await reload(free.call._id))!.prescriptionStatus).toBe('not_required');
    });

    it('is idempotent, and one failing call does not stop the rest', async () => {
      const a = await finishedCall();
      d.redis.advance(60);
      const b = await finishedCall();
      await setDeadline(a.call._id, new Date(Date.now() - 60_000));
      await setDeadline(b.call._id, new Date(Date.now() - 60_000));
      const spy = jest.spyOn(refundService, 'refundCallForExpiry').mockRejectedValueOnce(new Error('boom'));
      const first = await prescriptionService.sweep();
      spy.mockRestore();
      expect(first.errors).toBe(1);
      expect(first.expired).toBe(1);
      const second = await prescriptionService.sweep(); // picks up what failed, and does nothing twice
      expect(second.expired).toBe(1);
      expect((await prescriptionService.sweep()).expired).toBe(0);
      expect(await refundRows(a.call._id)).toBe(1);
      expect(await refundRows(b.call._id)).toBe(1);
    });
  });

  it('fixture sanity: the idempotency key row is released when a submission is rejected', async () => {
    const { doc, call } = await finishedCall({ seconds: 30 });
    expect((await submit(doc.auth, call._id, BODY, 'rejected-key')).status).toBe(409);
    expect(await IdempotencyKey.countDocuments({ key: 'rejected-key' })).toBe(0);
  });
});
