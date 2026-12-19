// Rate change requests (client decision 2026-12-15, replaces decision 3): the admin controls
// every doctor's rates; doctors propose, an admin approves (as submitted or edited) or rejects,
// from the queue or with the verification. Real replica set; FCM / Redis are doubles.
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { DoctorVerification } from '../doctorVerification/doctorVerification.model';
import { presenceService } from '../presence/presence.service';
import { RateRequest } from './rateRequest.model';

describe('Rate change requests', () => {
  useTestDb();
  beforeEach(async () => {
    installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  const RATES = { consultationRateDayPaise: 2000, consultationRateNightPaise: 3000 };

  const makeAdmin = async (status = 'active') => {
    const u = await User.create({
      name: 'Admin', email: `rr-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin', status,
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const submit = (auth: Record<string, string>, body: object) =>
    request(app).post('/api/v1/doctor/rate-requests').set(auth).send(body);
  const ownList = (auth: Record<string, string>, q = '') =>
    request(app).get(`/api/v1/doctor/rate-requests${q}`).set(auth);
  const adminList = (auth: Record<string, string>, q = '') =>
    request(app).get(`/api/v1/admin/rate-requests${q}`).set(auth);
  const approve = (auth: Record<string, string>, id: unknown, body: object = {}) =>
    request(app).post(`/api/v1/admin/rate-requests/${id}/approve`).set(auth).send(body);
  const reject = (auth: Record<string, string>, id: unknown, body: object) =>
    request(app).post(`/api/v1/admin/rate-requests/${id}/reject`).set(auth).send(body);
  const drainAll = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000), limit: 50 });
  const reload = (id: unknown) => Doctor.findById(id).lean();

  // ------------------------------------------------------------------ doctor submits
  describe('POST /doctor/rate-requests', () => {
    it('creates a pending request; the rates do not change until approval; every active admin is notified', async () => {
      const a1 = await makeAdmin();
      const a2 = await makeAdmin();
      await makeAdmin('blocked');
      const doc = await makeDoctor({ online: false });

      const res = await submit(doc.auth, RATES);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        status: 'pending',
        requested: RATES,
        previous: { consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 },
        approved: null,
        edited: false,
        replacedRequestId: null,
      });
      expect(await reload(doc.doctor._id)).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(0);

      const events = await OutboxEvent.find({ type: 'rate_request.submitted_admin_notice' }).lean();
      expect(events.map((e) => (e.payload as { userId: string }).userId).sort()).toEqual(
        [String(a1.user._id), String(a2.user._id)].sort(),
      );
      await drainAll();
      const notes = await Notification.find({ userId: a1.user._id }).lean();
      expect(notes).toHaveLength(1);
      expect(notes[0].title).toBe('New rate request');
      expect(notes[0].body).toContain('₹20/min');
      expect(notes[0].body).toContain('currently day ₹15/min');
    });

    it('a new request replaces the pending one (superseded); only one is ever pending', async () => {
      const doc = await makeDoctor({ online: false });
      const first = await submit(doc.auth, RATES);
      const second = await submit(doc.auth, { consultationRateDayPaise: 2200, consultationRateNightPaise: 3300 });
      expect(second.status).toBe(201);
      expect(second.body.data.replacedRequestId).toBe(first.body.data.id);
      expect(second.body.message).toMatch(/replaces your earlier pending request/);

      const old = (await RateRequest.findById(first.body.data.id).lean())!;
      expect(old).toMatchObject({ status: 'superseded' });
      expect(String(old.supersededBy)).toBe(second.body.data.id);
      expect(await RateRequest.countDocuments({ doctorId: doc.doctor._id, status: 'pending' })).toBe(1);
    });

    it('two concurrent submits leave exactly one pending request', async () => {
      const doc = await makeDoctor({ online: false });
      const results = await Promise.all([submit(doc.auth, RATES), submit(doc.auth, { consultationRateDayPaise: 2100, consultationRateNightPaise: 3100 })]);
      for (const r of results) expect([201, 409]).toContain(r.status);
      expect(await RateRequest.countDocuments({ doctorId: doc.doctor._id, status: 'pending' })).toBe(1);
    });

    it('validation: integer positive paise, both rates, no other keys; doctors only', async () => {
      const doc = await makeDoctor({ online: false });
      for (const body of [
        { consultationRateDayPaise: 2000.5, consultationRateNightPaise: 3000 },
        { consultationRateDayPaise: 0, consultationRateNightPaise: 3000 },
        { consultationRateDayPaise: '2000', consultationRateNightPaise: 3000 },
        { consultationRateDayPaise: 2000 },
        { ...RATES, doctorId: String(doc.doctor._id) },
        { ...RATES, status: 'approved' },
      ]) {
        expect((await submit(doc.auth, body)).status).toBe(400);
      }
      expect(await RateRequest.countDocuments({})).toBe(0);
      expect((await submit((await makePatient()).auth, RATES)).status).toBe(403);
      expect((await submit((await makeAdmin()).auth, RATES)).status).toBe(403);
      expect((await request(app).post('/api/v1/doctor/rate-requests').send(RATES)).status).toBe(401);
    });

    it('a retainer doctor proposes the same way', async () => {
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      expect((await submit(doc.auth, RATES)).status).toBe(201);
    });
  });

  // ------------------------------------------------------------------ doctor history
  describe('GET /doctor/rate-requests', () => {
    it('own history only, newest first, with status and pagination', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const other = await makeDoctor({ online: false });
      await submit(other.auth, RATES);
      const r1 = await submit(doc.auth, RATES);
      await reject(admin.auth, r1.body.data.id, { reason: 'Too high for a GP' });
      const r2 = await submit(doc.auth, { consultationRateDayPaise: 1800, consultationRateNightPaise: 2800 });

      const res = await ownList(doc.auth);
      expect(res.status).toBe(200);
      expect(res.body.data.map((r: { id: string }) => r.id)).toEqual([r2.body.data.id, r1.body.data.id]);
      expect(res.body.data[1]).toMatchObject({ status: 'rejected', rejectionReason: 'Too high for a GP' });
      expect(res.body.meta).toMatchObject({ page: 1, total: 2 });

      const page2 = await ownList(doc.auth, '?page=2&limit=1');
      expect(page2.body.data.map((r: { id: string }) => r.id)).toEqual([r1.body.data.id]);
      expect((await ownList(doc.auth, '?doctorId=x')).status).toBe(400);
      expect((await ownList((await makePatient()).auth)).status).toBe(403);
    });
  });

  // ------------------------------------------------------------------ admin decides
  describe('admin approve / reject', () => {
    it('approve as submitted: rates written, audited with the admin, doctor notified in-app', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const sent = await submit(doc.auth, RATES);

      const res = await approve(admin.auth, sent.body.data.id);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'approved', approved: RATES, edited: false, decidedVia: 'rate_request', doctorId: String(doc.doctor._id),
      });
      expect(await reload(doc.doctor._id)).toMatchObject(RATES);
      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id }).lean();
      expect(logs.map((l) => [l.field, l.oldValue, l.newValue]).sort()).toEqual([
        ['consultationRateDayPaise', 1500, 2000], ['consultationRateNightPaise', 2500, 3000],
      ]);
      expect(logs.every((l) => String(l.changedBy) === String(admin.user._id))).toBe(true);
      const row = (await RateRequest.findById(sent.body.data.id).lean())!;
      expect(String(row.decidedBy)).toBe(String(admin.user._id));

      await drainAll();
      const note = await Notification.findOne({ userId: doc.user._id }).lean();
      expect(note).toMatchObject({ title: 'Rates approved' });
      expect(note!.body).toContain('day ₹20/min, night ₹30/min');
    });

    it('approve with edited values: the edited rates apply and the doctor sees both', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const sent = await submit(doc.auth, RATES);
      const edited = { consultationRateDayPaise: 1800, consultationRateNightPaise: 2600 };

      expect((await approve(admin.auth, sent.body.data.id, { consultationRateDayPaise: 1800 })).status).toBe(400);
      expect((await approve(admin.auth, sent.body.data.id, { ...edited, note: 'x' })).status).toBe(400);
      const res = await approve(admin.auth, sent.body.data.id, edited);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ requested: RATES, approved: edited, edited: true });
      expect(res.body.message).toMatch(/edited/);
      expect(await reload(doc.doctor._id)).toMatchObject(edited);

      await drainAll();
      const note = await Notification.findOne({ userId: doc.user._id }).lean();
      expect(note!.body).toContain('with changes');
      expect(note!.body).toContain('you asked for day ₹20/min');
    });

    it('reject with a reason: rates stay, the doctor is notified; a reason is required', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const sent = await submit(doc.auth, RATES);

      expect((await reject(admin.auth, sent.body.data.id, {})).status).toBe(400);
      expect((await reject(admin.auth, sent.body.data.id, { reason: 'no' })).status).toBe(400);
      const res = await reject(admin.auth, sent.body.data.id, { reason: 'Above the platform guidance' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'rejected', rejectionReason: 'Above the platform guidance', approved: null });
      expect(await reload(doc.doctor._id)).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(0);

      await drainAll();
      const note = await Notification.findOne({ userId: doc.user._id }).lean();
      expect(note).toMatchObject({ title: 'Rate request rejected' });
      expect(note!.body).toContain('Above the platform guidance');
    });

    it('once only: decided or superseded is 409; unknown 404; admins only', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const first = await submit(doc.auth, RATES);
      const second = await submit(doc.auth, RATES);
      expect((await approve(admin.auth, first.body.data.id)).status).toBe(409);
      expect((await reject(admin.auth, first.body.data.id, { reason: 'old one' })).status).toBe(409);

      expect((await approve(doc.auth, second.body.data.id)).status).toBe(403);
      expect((await request(app).post(`/api/v1/admin/rate-requests/${second.body.data.id}/approve`).send({})).status).toBe(401);
      expect((await approve(admin.auth, second.body.data.id)).status).toBe(200);
      expect((await approve(admin.auth, second.body.data.id)).status).toBe(409);
      expect((await reject(admin.auth, second.body.data.id, { reason: 'too late' })).status).toBe(409);
      expect((await approve(admin.auth, new mongoose.Types.ObjectId())).status).toBe(404);
      expect((await approve(admin.auth, 'not-an-id')).status).toBe(400);
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(2);
      expect(await OutboxEvent.countDocuments({ type: 'rate_request.decided_doctor_notice' })).toBe(1);
    });

    it('approve and reject racing: exactly one wins', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor({ online: false });
      const sent = await submit(doc.auth, RATES);
      const [a, r] = await Promise.all([
        approve(admin.auth, sent.body.data.id),
        reject(admin.auth, sent.body.data.id, { reason: 'racing reject' }),
      ]);
      expect([a.status, r.status].sort()).toEqual([200, 409]);
      const row = (await RateRequest.findById(sent.body.data.id).lean())!;
      const doctor = (await reload(doc.doctor._id))!;
      if (row.status === 'approved') expect(doctor).toMatchObject(RATES);
      else expect(doctor).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
      expect(await OutboxEvent.countDocuments({ type: 'rate_request.decided_doctor_notice' })).toBe(1);
    });

    it('a call in progress keeps its snapshotted rate; the next call uses the approved one', async () => {
      const admin = await makeAdmin();
      const doc = await makeDoctor();
      const p1 = await makePatient(100000);
      const live = await callService.start({ userId: String(p1.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, live.callId);

      const sent = await submit(doc.auth, RATES);
      await approve(admin.auth, sent.body.data.id);
      expect((await Call.findById(live.callId).lean())!.ratePaisePerMin).toBe(1500);

      await Call.updateOne({ _id: live.callId }, { $set: { status: 'completed', endedAt: new Date() } });
      const p2 = await makePatient(100000);
      const next = await callService.start({ userId: String(p2.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      expect((await Call.findById(next.callId).lean())!.ratePaisePerMin).toBe(2000);
    });
  });

  // ------------------------------------------------------------------ admin list
  describe('GET /admin/rate-requests', () => {
    it('pending first then newest; filters by status and doctor; doctor brief with current rates', async () => {
      const admin = await makeAdmin();
      const d1 = await makeDoctor({ online: false });
      const d2 = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const a = await submit(d1.auth, RATES);
      await reject(admin.auth, a.body.data.id, { reason: 'try lower' });
      const b = await submit(d2.auth, RATES);
      const c = await submit(d1.auth, { consultationRateDayPaise: 1700, consultationRateNightPaise: 2700 });

      const all = await adminList(admin.auth);
      expect(all.status).toBe(200);
      expect(all.body.meta).toMatchObject({ total: 3 });
      expect(all.body.data.map((r: { id: string }) => r.id)).toEqual([c.body.data.id, b.body.data.id, a.body.data.id]);
      expect(all.body.data[1].doctor).toMatchObject({
        id: String(d2.doctor._id), name: d2.user.name, payoutMode: 'retainer',
        currentRates: { consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 },
      });
      expect(all.body.data[2]).toMatchObject({ status: 'rejected', decidedBy: String(admin.user._id) });

      const pending = await adminList(admin.auth, '?status=pending');
      expect(pending.body.data).toHaveLength(2);
      const ofD1 = await adminList(admin.auth, `?doctorId=${d1.doctor._id}`);
      expect(ofD1.body.data.map((r: { id: string }) => r.id)).toEqual([c.body.data.id, a.body.data.id]);
      const paged = await adminList(admin.auth, '?limit=1&page=3');
      expect(paged.body.data.map((r: { id: string }) => r.id)).toEqual([a.body.data.id]);

      expect((await adminList(admin.auth, '?status=bogus')).status).toBe(400);
      expect((await adminList(admin.auth, '?doctorId=nope')).status).toBe(400);
      expect((await adminList(d1.auth)).status).toBe(403);
    });
  });

  // ------------------------------------------------------------------ /doctor/me
  it('GET /doctor/me shows the approved rates and the pending request', async () => {
    const doc = await makeDoctor({ online: false, day: null, night: null });
    let me = (await request(app).get('/api/v1/doctor/me').set(doc.auth)).body.data;
    expect(me.rates).toMatchObject({ consultationRateDayPaise: null, consultationRateNightPaise: null, approved: false, pendingRequest: null });

    const sent = await submit(doc.auth, RATES);
    me = (await request(app).get('/api/v1/doctor/me').set(doc.auth)).body.data;
    expect(me.rates).toMatchObject({ approved: false, pendingRequest: { id: sent.body.data.id, status: 'pending', requested: RATES } });

    await approve((await makeAdmin()).auth, sent.body.data.id);
    me = (await request(app).get('/api/v1/doctor/me').set(doc.auth)).body.data;
    expect(me.rates).toMatchObject({ ...RATES, approved: true, pendingRequest: null });
  });

  // ------------------------------------------------------------------ onboarding
  describe('onboarding: the rates are approved with the verification', () => {
    const decide = (auth: Record<string, string>, id: unknown, body: object) =>
      request(app).post(`/api/v1/admin/verifications/${id}/decide`).set(auth).send(body);

    const newDoctor = async () => {
      const d = await makeDoctor({ online: false, approved: false, day: null, night: null });
      await Doctor.updateOne(
        { _id: d.doctor._id },
        { $set: { certificatePath: 'uploads/profile/cert.pdf', preferredPayout: 'upi', upiId: 'asha@upi' } },
      );
      const attempt = await DoctorVerification.create({
        doctorId: d.doctor._id, certificatePath: 'uploads/profile/cert.pdf', attemptNo: 1, status: 'pending', submittedAt: new Date(),
      });
      return { ...d, attempt };
    };
    const goOnline = (auth: Record<string, string>) =>
      request(app).put('/api/v1/doctor/availability').set(auth).send({ isOnline: true });

    it('approving the verification approves the pending rate request as submitted; then the doctor can go online', async () => {
      const admin = await makeAdmin();
      const d = await newDoctor();
      const sent = await submit(d.auth, RATES);
      // Still pending approval: refused for that first (same rule as the socket and heartbeat).
      expect((await goOnline(d.auth)).status).toBe(403);

      const res = await decide(admin.auth, d.attempt._id, { decision: 'approve' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        approvalStatus: 'approved',
        rates: { ...RATES, approved: true, rateRequestId: sent.body.data.id, edited: false },
      });
      expect(await RateRequest.findById(sent.body.data.id).lean()).toMatchObject({ status: 'approved', decidedVia: 'verification' });
      expect(await reload(d.doctor._id)).toMatchObject({ ...RATES, approvalStatus: 'approved' });
      expect(await SettingChangeLog.countDocuments({ entityId: d.doctor._id, changedBy: admin.user._id })).toBe(2);

      expect((await goOnline(d.auth)).status).toBe(200);
      expect(await presenceService.isOnline(String(d.doctor._id))).toBe(true);
    });

    it('approving with edited rates applies the edited values to the request', async () => {
      const admin = await makeAdmin();
      const d = await newDoctor();
      const sent = await submit(d.auth, RATES);
      const edited = { consultationRateDayPaise: 1600, consultationRateNightPaise: 2400 };
      const res = await decide(admin.auth, d.attempt._id, { decision: 'approve', rates: edited });
      expect(res.status).toBe(200);
      expect(res.body.data.rates).toMatchObject({ ...edited, approved: true, rateRequestId: sent.body.data.id, edited: true });
      expect(await reload(d.doctor._id)).toMatchObject(edited);
    });

    it('with no pending request, edited rates are set directly; with neither, the doctor has no rates and cannot go online', async () => {
      const admin = await makeAdmin();
      const direct = await newDoctor();
      const res = await decide(admin.auth, direct.attempt._id, { decision: 'approve', rates: RATES });
      expect(res.body.data.rates).toMatchObject({ ...RATES, approved: true, rateRequestId: null });
      expect(await reload(direct.doctor._id)).toMatchObject(RATES);

      const none = await newDoctor();
      const res2 = await decide(admin.auth, none.attempt._id, { decision: 'approve' });
      expect(res2.status).toBe(200);
      expect(res2.body.data.rates).toMatchObject({ consultationRateDayPaise: null, approved: false, rateRequestId: null });
      const online = await goOnline(none.auth);
      expect(online.status).toBe(422);
      expect(online.body.message).toMatch(/approved by the admin/);
    });

    it('rejecting the verification leaves the rate request pending; bad rates on approve are a 400 and nothing changes', async () => {
      const admin = await makeAdmin();
      const d = await newDoctor();
      const sent = await submit(d.auth, RATES);
      const bad = await decide(admin.auth, d.attempt._id, { decision: 'approve', rates: { consultationRateDayPaise: 1600 } });
      expect(bad.status).toBe(400);
      expect(await reload(d.doctor._id)).toMatchObject({ approvalStatus: 'pending', consultationRateDayPaise: null });

      const res = await decide(admin.auth, d.attempt._id, {
        decision: 'reject', rejectionReason: 'illegible_document', rejectionNote: 'Please upload a clearer scan', resubmissionAllowed: true,
      });
      expect(res.status).toBe(200);
      expect(await RateRequest.findById(sent.body.data.id).lean()).toMatchObject({ status: 'pending' });
      expect(await reload(d.doctor._id)).toMatchObject({ consultationRateDayPaise: null });
    });
  });
});
