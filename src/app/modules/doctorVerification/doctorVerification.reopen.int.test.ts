// Admin reopen of an approved doctor's verification (2026-12-23), and the submit guard for an
// approved or suspended doctor. Real replica set; Redis, Agora, FCM, storage and the realtime
// emitter are doubles.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  Doubles, installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { presenceService } from '../presence/presence.service';
import { DoctorOnlineSession } from '../presence/onlineSession.model';
import { DoctorVerification } from './doctorVerification.model';

type Auth = Record<string, string>;
const REASON = 'Signature on file is unreadable';

describe('Verification reopen', () => {
  useTestDb();
  let d: Doubles;
  beforeEach(async () => {
    d = installDoubles();
    setStorage(new InMemoryStorage());
    await makeSettings();
  });
  afterAll(() => {
    removeDoubles();
    setStorage(null);
  });

  const makeAdmin = async () => {
    const u = await User.create({ name: 'Admin', email: `reopen-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const reopen = (auth: Auth, id: unknown, body: object = { reason: REASON }) =>
    request(app).post(`/api/v1/admin/doctors/${id}/reopen-verification`).set(auth).send(body);
  const submit = (auth: Auth) => request(app).post('/api/v1/doctor/verification').set(auth).send({});
  const me = async (auth: Auth) => (await request(app).get('/api/v1/doctor/me').set(auth)).body.data;
  const goOnline = (auth: Auth) => request(app).put('/api/v1/doctor/availability').set(auth).send({ isOnline: true });
  const drain = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000), limit: 50 });
  const asDoctor = (doc: { user: { _id: unknown } }) => ({ userId: String(doc.user._id), role: 'doctor' });
  const asPatient = (p: { user: { _id: unknown } }) => ({ userId: String(p.user._id), role: 'patient' });

  /** An approved doctor with an approved attempt on file and a certificate on the profile. */
  const approvedDoctor = async (opts: Parameters<typeof makeDoctor>[0] = {}) => {
    const doc = await makeDoctor(opts);
    await Doctor.updateOne(
      { _id: doc.doctor._id },
      { certificatePath: 'uploads/profile/cert.pdf', registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' },
    );
    const attempt = await DoctorVerification.create({
      doctorId: doc.doctor._id, certificatePath: 'uploads/profile/cert.pdf', attemptNo: 1, status: 'approved',
      submittedAt: new Date('2026-01-01T00:00:00Z'), reviewedAt: new Date('2026-01-02T00:00:00Z'), reviewedBy: new mongoose.Types.ObjectId(),
    });
    return { ...doc, attempt };
  };

  // ------------------------------------------------------- submit guard (A.1)
  describe('POST /doctor/verification by an approved or suspended doctor', () => {
    it('approved: 409 verification_closed, nothing created, no admin notice', async () => {
      await makeAdmin();
      const doc = await approvedDoctor({ online: false });
      const res = await submit(doc.auth);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('verification_closed');
      expect(await DoctorVerification.countDocuments({ doctorId: doc.doctor._id })).toBe(1);
      expect(await OutboxEvent.countDocuments({ type: 'verification.submitted_admin_notice' })).toBe(0);
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('approved');
    });

    it('approved without any attempt on file: also 409 verification_closed', async () => {
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { certificatePath: 'uploads/profile/cert.pdf' });
      const res = await submit(doc.auth);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('verification_closed');
      expect(await DoctorVerification.countDocuments()).toBe(0);
    });

    it('suspended: 409 verification_closed, nothing changes', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor({ online: false });
      expect((await request(app).post(`/api/v1/admin/doctors/${doc.doctor._id}/suspend`).set(admin.auth).send({ reason: 'Under review' })).status).toBe(200);
      const res = await submit(doc.auth);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('verification_closed');
      expect(await DoctorVerification.countDocuments({ doctorId: doc.doctor._id })).toBe(1);
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('suspended');
    });
  });

  // ------------------------------------------------------------- reopen (A.2)
  describe('POST /admin/doctors/:id/reopen-verification', () => {
    it('rejects with resubmission allowed, audits, notifies with the reason, keeps the earlier decision', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor({ online: false });

      const res = await reopen(admin.auth, doc.doctor._id);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: String(doc.doctor._id),
        approvalStatus: 'rejected',
        verificationId: String(doc.attempt._id),
        resubmissionAllowed: true,
        reason: REASON,
        reopenedBy: String(admin.user._id),
        wentOffline: true,
      });

      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('rejected');
      const attempt = (await DoctorVerification.findById(doc.attempt._id).lean())!;
      expect(attempt).toMatchObject({ status: 'rejected', rejectionReason: 'other', rejectionNote: REASON, resubmissionAllowed: true });
      expect(String(attempt.reviewedBy)).toBe(String(admin.user._id));
      expect(attempt.reopen).toMatchObject({ reason: REASON, previous: { status: 'approved', reviewedAt: new Date('2026-01-02T00:00:00Z') } });
      expect(String(attempt.reopen!.reopenedBy)).toBe(String(admin.user._id));

      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id }).lean();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ field: 'approvalStatus', oldValue: 'approved', newValue: 'rejected', reason: REASON });
      expect(String(logs[0].changedBy)).toBe(String(admin.user._id));

      expect(d.realtime.to(String(doc.user._id), 'doctor:verification_reopened')).toHaveLength(1);
      expect(await OutboxEvent.countDocuments({ type: 'verification.reopened_doctor_notice' })).toBe(1);
      await drain();
      const notes = await Notification.find({ userId: doc.user._id }).lean();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ type: 'verification', title: 'Verification reopened' });
      expect(notes[0].body).toContain(REASON);
      expect(notes[0].data).toMatchObject({ kind: 'verification_reopened', verificationId: String(doc.attempt._id), reason: REASON, resubmissionAllowed: true });
      await drain(); // a second drain delivers nothing new
      expect(await Notification.countDocuments({ userId: doc.user._id })).toBe(1);

      // The app sees a rejection it may resubmit, with the fields unlocked.
      const data = await me(doc.auth);
      expect(data).toMatchObject({
        approvalStatus: 'rejected',
        verification: { status: 'rejected', attemptNo: 1, rejectionReason: 'other', rejectionNote: REASON, resubmissionAllowed: true },
        lockedFields: [],
      });
    });

    it('then the doctor resubmits (attempt 2) and an approval restores them', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor({ online: false });
      await reopen(admin.auth, doc.doctor._id);

      const sub = await submit(doc.auth);
      expect(sub.status).toBe(201);
      expect(sub.body.data).toMatchObject({ attemptNo: 2, status: 'pending' });

      const decided = await request(app).post(`/api/v1/admin/verifications/${sub.body.data.id}/decide`).set(admin.auth).send({ decision: 'approve' });
      expect(decided.status).toBe(200);
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('approved');
      expect((await me(doc.auth)).verification).toMatchObject({ status: 'approved', attemptNo: 2 });
    });

    it('a doctor approved without any attempt on file: reopened, and may submit a first attempt', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { certificatePath: 'uploads/profile/cert.pdf' });
      const res = await reopen(admin.auth, doc.doctor._id);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ approvalStatus: 'rejected', verificationId: null });
      expect((await submit(doc.auth)).status).toBe(201);
    });

    it('a latest rejected attempt that disallowed resubmission is opened for resubmission', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { certificatePath: 'uploads/profile/cert.pdf' });
      await DoctorVerification.create({
        doctorId: doc.doctor._id, certificatePath: 'uploads/profile/cert.pdf', attemptNo: 1, status: 'rejected',
        rejectionReason: 'details_mismatch', rejectionNote: 'Old', resubmissionAllowed: false, submittedAt: new Date(), reviewedAt: new Date(),
      });
      expect((await reopen(admin.auth, doc.doctor._id)).status).toBe(200);
      const attempt = (await DoctorVerification.findOne({ doctorId: doc.doctor._id }).lean())!;
      expect(attempt).toMatchObject({ resubmissionAllowed: true, rejectionNote: REASON, reopen: { previous: { status: 'rejected', rejectionNote: 'Old', resubmissionAllowed: false } } });
      expect((await submit(doc.auth)).status).toBe(201);
    });

    it('approved doctors only: 409 not_approved for pending, rejected and suspended; nothing changes', async () => {
      const admin = await makeAdmin();
      const pending = await makeDoctor({ online: false, approved: false });
      const r1 = await reopen(admin.auth, pending.doctor._id);
      expect(r1.status).toBe(409);
      expect(r1.body.meta.code).toBe('not_approved');

      const suspended = await approvedDoctor({ online: false });
      await request(app).post(`/api/v1/admin/doctors/${suspended.doctor._id}/suspend`).set(admin.auth).send({ reason: 'Under review' });
      const r2 = await reopen(admin.auth, suspended.doctor._id);
      expect(r2.status).toBe(409);
      expect(r2.body.meta.code).toBe('not_approved');
      expect((await Doctor.findById(suspended.doctor._id).lean())!.approvalStatus).toBe('suspended');

      const twice = await approvedDoctor({ online: false });
      expect((await reopen(admin.auth, twice.doctor._id)).status).toBe(200);
      const r3 = await reopen(admin.auth, twice.doctor._id);
      expect(r3.status).toBe(409);
      expect(r3.body.meta.code).toBe('not_approved');
      expect(await OutboxEvent.countDocuments({ type: 'verification.reopened_doctor_notice' })).toBe(1);
      expect(await SettingChangeLog.countDocuments({ entityId: twice.doctor._id })).toBe(1);
    });

    it('409 verification_pending while an attempt awaits review', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor({ online: false });
      await DoctorVerification.create({ doctorId: doc.doctor._id, certificatePath: 'uploads/profile/cert.pdf', attemptNo: 2, status: 'pending', submittedAt: new Date() });
      const res = await reopen(admin.auth, doc.doctor._id);
      expect(res.status).toBe(409);
      expect(res.body.meta.code).toBe('verification_pending');
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('approved');
    });

    it('validates the reason, 404 for an unknown doctor, admin only', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor({ online: false });
      expect((await reopen(admin.auth, doc.doctor._id, {})).status).toBe(400);
      expect((await reopen(admin.auth, doc.doctor._id, { reason: '  x ' })).status).toBe(400);
      expect((await reopen(admin.auth, doc.doctor._id, { reason: REASON, extra: 1 })).status).toBe(400);
      expect((await reopen(admin.auth, new mongoose.Types.ObjectId())).status).toBe(404);
      expect((await reopen(admin.auth, 'not-an-id')).status).toBe(400);
      expect((await reopen(doc.auth, doc.doctor._id)).status).toBe(403);
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('approved');
    });

    // ----------------------------------------------------------- race (A.4)
    it('two admins reopening at once: exactly one succeeds', async () => {
      const [a1, a2] = [await makeAdmin(), await makeAdmin()];
      const doc = await approvedDoctor({ online: false });
      const results = await Promise.all([reopen(a1.auth, doc.doctor._id), reopen(a2.auth, doc.doctor._id)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.meta.code).toBe('not_approved');
      expect(await OutboxEvent.countDocuments({ type: 'verification.reopened_doctor_notice' })).toBe(1);
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(1);
      const attempt = (await DoctorVerification.findById(doc.attempt._id).lean())!;
      expect(attempt.reopen!.previous.status).toBe('approved');
    });
  });

  // ------------------------------------------------- after a reopen (A.3)
  describe('a reopened doctor', () => {
    it('goes offline at once and cannot come back online by any way in', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor();
      await presenceService.goOnline(String(doc.user._id));
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(true);

      expect((await reopen(admin.auth, doc.doctor._id)).status).toBe(200);
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);
      expect((await Doctor.findById(doc.doctor._id).lean())!.isOnline).toBe(false);
      expect(await DoctorOnlineSession.countDocuments({ doctorId: doc.doctor._id, endedAt: null })).toBe(0);

      const res = await goOnline(doc.auth);
      expect(res.status).toBe(403);
      expect(res.body.meta.code).toBe('not_approved');
      expect(await presenceService.goOnline(String(doc.user._id))).toBeNull();
      expect(await presenceService.renew(String(doc.doctor._id))).toEqual({ revived: false });
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);
    });

    it('gets no new calls and is hidden from patients', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor();
      await reopen(admin.auth, doc.doctor._id);
      await presenceService.heartbeat(String(doc.doctor._id)); // even with a stray presence key

      const patient = await makePatient();
      const call = await request(app).post('/api/v1/calls').set(patient.auth).set('Idempotency-Key', 'k1').send({ doctorId: String(doc.doctor._id) });
      expect(call.status).toBe(404);
      expect(await Call.countDocuments()).toBe(0);
      expect((await request(app).get(`/api/v1/doctors/${doc.doctor._id}`)).status).toBe(404);
    });

    it('a call ringing at reopen time can still be answered, and is billed normally', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor();
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });

      expect((await reopen(admin.auth, doc.doctor._id)).status).toBe(200);

      const acc = await request(app).post(`/api/v1/calls/${out.callId}/accept`).set(doc.auth);
      expect(acc.status).toBe(200);
      await talk((await Call.findById(out.callId).lean())!, 90);
      expect(await callService.finalize(out.callId)).toBe('billed');
      expect((await Call.findById(out.callId).lean())!).toMatchObject({ status: 'completed', billedMinutes: 2, grossPaise: 3000, prescriptionStatus: 'pending' });
    });

    it('an active call finishes and is billed; the prescription is submitted before its deadline; earnings and withdrawals work', async () => {
      const admin = await makeAdmin();
      const doc = await approvedDoctor();
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept(asDoctor(doc), out.callId);

      expect((await reopen(admin.auth, doc.doctor._id)).status).toBe(200);

      await talk((await Call.findById(out.callId).lean())!, 120);
      expect(await callService.finalize(out.callId)).toBe('billed');
      expect((await Call.findById(out.callId).lean())!).toMatchObject({ status: 'completed', billedMinutes: 2, grossPaise: 3000, prescriptionStatus: 'pending' });
      expect(await DoctorEarning.findOne({ callId: out.callId }).lean()).toMatchObject({ status: 'held', netPaise: 2400 });

      const rx = await request(app)
        .post(`/api/v1/calls/${out.callId}/prescription`)
        .set(doc.auth)
        .set('Idempotency-Key', 'rx-1')
        .send({ chiefComplaint: 'Fever', advice: 'Rest', medicines: [{ name: 'Paracetamol 500', dosage: '1', frequency: 'twice a day', duration: '3 days' }] });
      expect(rx.status).toBe(201);
      expect((await DoctorEarning.findOne({ callId: out.callId }).lean())!.status).toBe('released');

      expect((await request(app).get('/api/v1/doctor/earnings').set(doc.auth)).status).toBe(200);
      await Doctor.updateOne({ _id: doc.doctor._id }, { preferredPayout: 'upi', upiId: 'asha@upi' });
      await DoctorEarning.create({
        callId: new mongoose.Types.ObjectId(), doctorId: doc.doctor._id, grossPaise: 15000, commissionPaise: 3000, netPaise: 12000,
        status: 'released', heldAt: new Date('2026-01-01T00:00:00Z'), releasedAt: new Date('2026-01-01T01:00:00Z'),
      });
      const wd = await request(app).post('/api/v1/doctor/withdrawals').set(doc.auth).set('Idempotency-Key', 'wd-1').send({ amountPaise: 12000 });
      expect(wd.status).toBe(201);
    });
  });
});
