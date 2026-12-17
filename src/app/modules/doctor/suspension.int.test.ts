// Doctor suspension (admin, 2026-12-17). Real replica set; Redis, Agora, FCM, storage and the
// realtime emitter are doubles.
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
import { Doctor } from './doctor.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { presenceService } from '../presence/presence.service';
import { DoctorOnlineSession } from '../presence/onlineSession.model';

type Auth = Record<string, string>;

describe('Doctor suspension', () => {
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
    const u = await User.create({ name: 'Admin', email: `susp-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const suspend = (auth: Auth, id: unknown, body: object = { reason: 'Repeated patient complaints' }) =>
    request(app).post(`/api/v1/admin/doctors/${id}/suspend`).set(auth).send(body);
  const unsuspend = (auth: Auth, id: unknown, body: object = {}) =>
    request(app).post(`/api/v1/admin/doctors/${id}/unsuspend`).set(auth).send(body);
  const me = async (auth: Auth) => (await request(app).get('/api/v1/doctor/me').set(auth)).body.data;
  const goOnline = (auth: Auth) => request(app).put('/api/v1/doctor/availability').set(auth).send({ isOnline: true });
  const drain = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000), limit: 50 });
  const asDoctor = (doc: { user: { _id: unknown } }) => ({ userId: String(doc.user._id), role: 'doctor' });
  const asPatient = (p: { user: { _id: unknown } }) => ({ userId: String(p.user._id), role: 'patient' });

  // ------------------------------------------------------------------ suspend
  describe('POST /admin/doctors/:id/suspend', () => {
    it('records date, reason and admin, audits, notifies the doctor and takes them offline at once', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor(); // online
      await presenceService.goOnline(String(doc.user._id));
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(true);

      const res = await suspend(admin.auth, doc.doctor._id);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        id: String(doc.doctor._id),
        approvalStatus: 'suspended',
        previousApprovalStatus: 'approved',
        suspension: { reason: 'Repeated patient complaints', suspendedBy: String(admin.user._id) },
        wentOffline: true,
      });

      const saved = await Doctor.findById(doc.doctor._id).lean();
      expect(saved).toMatchObject({ approvalStatus: 'suspended', isOnline: false });
      expect(saved!.suspension).toMatchObject({ reason: 'Repeated patient complaints', suspendedBy: admin.user._id, previousApprovalStatus: 'approved' });
      expect(saved!.suspension!.suspendedAt).toBeInstanceOf(Date);

      // Offline now: key gone, online session closed.
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);
      expect(await DoctorOnlineSession.countDocuments({ doctorId: doc.doctor._id, endedAt: null })).toBe(0);

      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id }).sort({ field: 1 }).lean();
      expect(logs.map((l) => [l.field, l.oldValue, l.changedBy.toString()])).toEqual([
        ['approvalStatus', 'approved', String(admin.user._id)],
        ['suspension', null, String(admin.user._id)],
      ]);
      expect(logs[1].newValue).toMatchObject({ action: 'suspend', reason: 'Repeated patient complaints' });

      expect(d.realtime.to(String(doc.user._id), 'doctor:suspended')).toHaveLength(1);
      expect(await OutboxEvent.countDocuments({ type: 'doctor.suspended_notice' })).toBe(1);
      await drain();
      const [note] = await Notification.find({ userId: doc.user._id }).lean();
      expect(note.title).toBe('Account suspended');
      expect(note.body).toContain('Repeated patient complaints');
    });

    it('validates, refuses twice, 404 for an unknown doctor, admin only', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      expect((await suspend(admin.auth, doc.doctor._id, {})).status).toBe(400);
      expect((await suspend(admin.auth, doc.doctor._id, { reason: 'x' })).status).toBe(400);
      expect((await suspend(admin.auth, new mongoose.Types.ObjectId())).status).toBe(404);
      expect((await suspend(doc.auth, doc.doctor._id)).status).toBe(403);
      expect((await suspend(admin.auth, doc.doctor._id)).status).toBe(200);
      expect((await suspend(admin.auth, doc.doctor._id)).status).toBe(409);
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(2);
    });

    it('two admins suspending at once: exactly one succeeds', async () => {
      const [a1, a2] = [await makeAdmin(), await makeAdmin()];
      const doc = await makeDoctor({ online: false });
      const results = await Promise.all([suspend(a1.auth, doc.doctor._id), suspend(a2.auth, doc.doctor._id)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await OutboxEvent.countDocuments({ type: 'doctor.suspended_notice' })).toBe(1);
    });
  });

  // ------------------------------------------------------- what suspension does
  describe('a suspended doctor', () => {
    const suspended = async (opts: Parameters<typeof makeDoctor>[0] = {}) => {
      const admin = await makeAdmin();
      const doc = await makeDoctor(opts);
      expect((await suspend(admin.auth, doc.doctor._id)).status).toBe(200);
      return { admin, doc };
    };

    it('can still sign in and see /doctor/me with the suspension, history and earnings', async () => {
      const { doc } = await suspended({ online: false });
      const data = await me(doc.auth);
      expect(data).toMatchObject({ approvalStatus: 'suspended', suspended: true, suspension: { reason: 'Repeated patient complaints' } });
      expect(Date.parse(data.suspension.suspendedAt)).not.toBeNaN();
      expect((await request(app).get('/api/v1/calls').set(doc.auth)).status).toBe(200);
      expect((await request(app).get('/api/v1/doctor/earnings').set(doc.auth)).status).toBe(200);
    });

    it('cannot go online: HTTP toggle, socket connect, and a heartbeat after the key was cleared', async () => {
      const { doc } = await suspended({ online: false });
      const res = await goOnline(doc.auth);
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('suspended');
      expect(await presenceService.goOnline(String(doc.user._id))).toBeNull();
      expect(await presenceService.renew(String(doc.doctor._id))).toEqual({ revived: false });
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);
      expect((await Doctor.findById(doc.doctor._id).lean())!.isOnline).toBe(false);
    });

    it('is hidden from the patient doctor list and GET /doctors/:id, and gets no new calls', async () => {
      const visible = await makeDoctor();
      const { doc } = await suspended();
      // Even if the presence key were somehow still there, call start refuses.
      await presenceService.heartbeat(String(doc.doctor._id));

      const list = await request(app).get('/api/v1/doctors');
      expect(list.status).toBe(200);
      const ids = list.body.data.map((x: { id: string }) => x.id);
      expect(ids).toContain(String(visible.doctor._id));
      expect(ids).not.toContain(String(doc.doctor._id));
      expect((await request(app).get(`/api/v1/doctors/${doc.doctor._id}`)).status).toBe(404);

      const patient = await makePatient();
      const call = await request(app).post('/api/v1/calls').set(patient.auth).set('Idempotency-Key', 'k1').send({ doctorId: String(doc.doctor._id) });
      expect(call.status).toBe(404);
      expect(await Call.countDocuments()).toBe(0);
    });

    it('a call still ringing at suspension time cannot be accepted', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor();
      const patient = await makePatient();
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await suspend(admin.auth, doc.doctor._id);
      const res = await request(app).post(`/api/v1/calls/${out.callId}/accept`).set(doc.auth);
      expect(res.status).toBe(403);
      expect((await Call.findById(out.callId).lean())!.status).toBe('ringing'); // times out as missed
    });

    it('an active call finishes and is billed; the pending prescription can still be submitted', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept(asDoctor(doc), out.callId);

      expect((await suspend(admin.auth, doc.doctor._id)).status).toBe(200);

      const call = (await Call.findById(out.callId).lean())!;
      await talk(call, 120);
      expect(await callService.finalize(out.callId)).toBe('billed');
      const done = (await Call.findById(out.callId).lean())!;
      expect(done).toMatchObject({ status: 'completed', billedMinutes: 2, grossPaise: 3000, prescriptionStatus: 'pending' });
      expect(await DoctorEarning.findOne({ callId: out.callId }).lean()).toMatchObject({ status: 'held', netPaise: 2400 });

      const rx = await request(app)
        .post(`/api/v1/calls/${out.callId}/prescription`)
        .set(doc.auth)
        .set('Idempotency-Key', 'rx-1')
        .send({ chiefComplaint: 'Fever', advice: 'Rest', medicines: [{ name: 'Paracetamol 500', dosage: '1', frequency: 'twice a day', duration: '3 days' }] });
      expect(rx.status).toBe(201);
      expect((await Call.findById(out.callId).lean())!.prescriptionStatus).toBe('submitted');
      expect((await DoctorEarning.findOne({ callId: out.callId }).lean())!.status).toBe('released');
    });

    it('can still withdraw, and the admin can still reject the request', async () => {
      const { admin, doc } = await suspended({ online: false });
      await Doctor.updateOne(
        { _id: doc.doctor._id },
        { preferredPayout: 'upi', upiId: 'asha@upi' },
      );
      await DoctorEarning.create({
        callId: new mongoose.Types.ObjectId(), doctorId: doc.doctor._id, grossPaise: 15000, commissionPaise: 3000, netPaise: 12000,
        status: 'released', heldAt: new Date('2026-01-01T00:00:00Z'), releasedAt: new Date('2026-01-01T01:00:00Z'),
      });
      const wd = await request(app).post('/api/v1/doctor/withdrawals').set(doc.auth).set('Idempotency-Key', 'wd-1').send({ amountPaise: 12000 });
      expect(wd.status).toBe(201);
      const decided = await request(app)
        .post(`/api/v1/admin/withdrawals/${wd.body.data.withdrawalId}/decide`)
        .set(admin.auth)
        .send({ decision: 'rejected', reason: 'Account under review' });
      expect(decided.status).toBe(200);
    });

    it('a verification cannot be decided while suspended (it would overwrite the suspension)', async () => {
      const { admin, doc } = await suspended({ online: false });
      const attempt = await DoctorVerification.create({
        doctorId: doc.doctor._id, certificatePath: 'uploads/cert.pdf', attemptNo: 1, status: 'pending', submittedAt: new Date(),
      });
      const res = await request(app).post(`/api/v1/admin/verifications/${attempt._id}/decide`).set(admin.auth).send({ decision: 'approve' });
      expect(res.status).toBe(409);
      expect((await Doctor.findById(doc.doctor._id).lean())!.approvalStatus).toBe('suspended');
    });

    it('shows in the admin doctor list with the suspension, and the suspended filter works', async () => {
      const { admin, doc } = await suspended({ online: false });
      await makeDoctor({ online: false });
      const res = await request(app).get('/api/v1/admin/doctors?approvalStatus=suspended').set(admin.auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({ id: String(doc.doctor._id), approvalStatus: 'suspended', suspension: { reason: 'Repeated patient complaints', previousApprovalStatus: 'approved' } });
    });

    it('is not the same as a blocked user: suspended can sign in, blocked cannot', async () => {
      const { doc } = await suspended({ online: false });
      expect((await request(app).get('/api/v1/doctor/me').set(doc.auth)).status).toBe(200);
      await User.updateOne({ _id: doc.user._id }, { status: 'blocked' });
      expect((await request(app).get('/api/v1/doctor/me').set(doc.auth)).status).toBe(403);
    });
  });

  // ---------------------------------------------------------------- unsuspend
  describe('POST /admin/doctors/:id/unsuspend', () => {
    it('restores approved, clears the suspension, audits the note, notifies; the doctor can go online again', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      await suspend(admin.auth, doc.doctor._id);

      const res = await unsuspend(admin.auth, doc.doctor._id, { note: 'Complaints resolved' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ approvalStatus: 'approved', note: 'Complaints resolved', wasSuspended: { reason: 'Repeated patient complaints' } });

      const saved = await Doctor.findById(doc.doctor._id).lean();
      expect(saved).toMatchObject({ approvalStatus: 'approved', suspension: null, isOnline: false });
      const data = await me(doc.auth);
      expect(data).toMatchObject({ suspended: false, suspension: null });

      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id, field: 'suspension' }).sort({ changedAt: 1 }).lean();
      expect(logs).toHaveLength(2);
      expect(logs[1].oldValue).toMatchObject({ reason: 'Repeated patient complaints' });
      expect(logs[1].newValue).toMatchObject({ action: 'unsuspend', note: 'Complaints resolved' });

      expect(d.realtime.to(String(doc.user._id), 'doctor:unsuspended')).toHaveLength(1);
      await drain();
      const titles = (await Notification.find({ userId: doc.user._id }).lean()).map((n) => n.title).sort();
      expect(titles).toEqual(['Account suspended', 'Suspension lifted']);

      await Doctor.updateOne({ _id: doc.doctor._id }, { preferredPayout: 'upi', upiId: 'asha@upi' }); // going online needs a payout destination
      const online = await goOnline(doc.auth);
      expect(online.status).toBe(200);
      expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(true);
    });

    it('restores the status from before the suspension (a pending doctor stays pending)', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false, approved: false });
      await suspend(admin.auth, doc.doctor._id);
      expect((await unsuspend(admin.auth, doc.doctor._id)).body.data.approvalStatus).toBe('pending');
    });

    it('can suspend again after a lift (a new notice each time)', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      await suspend(admin.auth, doc.doctor._id);
      await unsuspend(admin.auth, doc.doctor._id);
      expect((await suspend(admin.auth, doc.doctor._id, { reason: 'Second incident' })).status).toBe(200);
      expect(await OutboxEvent.countDocuments({ type: 'doctor.suspended_notice' })).toBe(2);
    });

    it('409 when not suspended, 404 unknown, admin only', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      expect((await unsuspend(admin.auth, doc.doctor._id)).status).toBe(409);
      expect((await unsuspend(admin.auth, new mongoose.Types.ObjectId())).status).toBe(404);
      expect((await unsuspend(doc.auth, doc.doctor._id)).status).toBe(403);
      expect((await unsuspend(admin.auth, doc.doctor._id, { note: 'x'.repeat(1001) })).status).toBe(400);
    });
  });
});
