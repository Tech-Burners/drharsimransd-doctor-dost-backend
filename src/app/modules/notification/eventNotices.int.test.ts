// The doctor's own retainer usage on GET /doctor/me, and the in-app notices for a submitted
// prescription (patient) and a missed call (doctor), 2026-12-23. Real replica set; Redis, Agora,
// FCM, storage and the realtime emitter are doubles.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorOnlineSession } from '../presence/onlineSession.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from './notification.model';
import { NotificationSetting } from '../notificationSetting/notificationSetting.model';

type Auth = Record<string, string>;
const HOUR = 3600_000;

describe('Doctor usage on /doctor/me, prescription-submitted and missed-call notices', () => {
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

  const adminAuth = async () => {
    const u = await User.create({ name: 'Admin', email: `en-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` };
  };
  const me = async (auth: Auth) => (await request(app).get('/api/v1/doctor/me').set(auth)).body.data;
  const drain = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000), limit: 50 });
  const asPatient = (p: { user: { _id: unknown } }) => ({ userId: String(p.user._id), role: 'patient' });
  const asDoctor = (doc: { user: { _id: unknown } }) => ({ userId: String(doc.user._id), role: 'doctor' });

  // ------------------------------------------------------------- B.1 usage
  describe('GET /doctor/me retainerUsage', () => {
    it('is null for a commission doctor', async () => {
      const doc = await makeDoctor({ online: false });
      const data = await me(doc.auth);
      expect(data.payoutMode).toBe('commission');
      expect(data.retainerUsage).toBeNull();
    });

    it('retainer: the current period start, call minutes and online hours, the same as the admin usage; no thresholds', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const periodStart = new Date(Date.now() - 3 * 24 * HOUR);
      await Doctor.updateOne(
        { _id: doc.doctor._id },
        { 'retainerUsage.periodStartedAt': periodStart, 'retainerUsage.settlementPeriodStartedAt': periodStart, 'retainerUsage.carriedOnlineSeconds': 1800 },
      );
      // 2.5 h online inside the period, and one retainer call of 125 s talk time.
      const sStart = new Date(Date.now() - 2 * 24 * HOUR);
      await DoctorOnlineSession.create({
        doctorId: doc.doctor._id, startedAt: sStart, lastSeenAt: new Date(sStart.getTime() + 2.5 * HOUR),
        endedAt: new Date(sStart.getTime() + 2.5 * HOUR), isOpen: false, endReason: 'offline',
      });
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept(asDoctor(doc), out.callId);
      await talk((await Call.findById(out.callId).lean())!, 125);
      expect(await callService.finalize(out.callId)).toBe('billed');

      const own = (await me(doc.auth)).retainerUsage;
      expect(Object.keys(own).sort()).toEqual(['callMinutes', 'callSeconds', 'onlineHours', 'onlineSeconds', 'periodStartedAt']);
      expect(own).toMatchObject({
        periodStartedAt: periodStart.toISOString(),
        callSeconds: 125,
        callMinutes: 2,
        onlineSeconds: 1800 + 9000,
        onlineHours: 3,
      });

      const adminView = (await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(admin)).body.data;
      expect(own).toEqual({
        periodStartedAt: adminView.periodStartedAt,
        callSeconds: adminView.callSeconds,
        callMinutes: adminView.callMinutes,
        onlineSeconds: adminView.onlineSeconds,
        onlineHours: adminView.onlineHours,
      });
    });
  });

  // ------------------------------------------------- B.2 prescription submitted
  describe('prescription submitted -> patient notice', () => {
    const RX = { chiefComplaint: 'Fever and cough', advice: 'Rest', medicines: [{ name: 'Paracetamol 500', dosage: '1', frequency: 'twice a day', duration: '3 days' }] };

    const endedCall = async () => {
      const doc = await makeDoctor();
      await Doctor.updateOne({ _id: doc.doctor._id }, { registrationNumber: 'TMC/1', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      await callService.accept(asDoctor(doc), out.callId);
      await talk((await Call.findById(out.callId).lean())!, 120);
      expect(await callService.finalize(out.callId)).toBe('billed');
      return { doc, patient, callId: out.callId };
    };
    const submitRx = (auth: Auth, callId: string, key: string) =>
      request(app).post(`/api/v1/calls/${callId}/prescription`).set(auth).set('Idempotency-Key', key).send(RX);

    it('exactly one in-app notice with the callId and no medical content, also on retries', async () => {
      const { doc, patient, callId } = await endedCall();
      expect((await submitRx(doc.auth, callId, 'rx-1')).status).toBe(201);
      expect((await submitRx(doc.auth, callId, 'rx-1')).status).toBe(201); // idempotent replay
      expect((await submitRx(doc.auth, callId, 'rx-2')).status).toBe(409); // already submitted

      const events = await OutboxEvent.find({ type: 'prescription.submitted_patient_notice' }).lean();
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual({ userId: String(patient.user._id), callId });

      await drain();
      await drain();
      const notes = await Notification.find({ userId: patient.user._id }).lean();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ type: 'prescription', title: 'Prescription submitted' });
      expect(notes[0].data).toEqual({ kind: 'prescription_submitted', callId, outboxEventId: String(events[0]._id) });
      const text = `${notes[0].title} ${notes[0].body}`;
      for (const medical of ['Fever', 'cough', 'Paracetamol', 'Rest']) expect(text).not.toContain(medical);
      // The doctor gets nothing for it.
      expect(await Notification.countDocuments({ userId: doc.user._id })).toBe(0);

      // The client view hides the delivery key.
      const list = await request(app).get('/api/v1/notifications').set(patient.auth);
      expect(list.body.data[0].data).toEqual({ kind: 'prescription_submitted', callId });
    });

    it('respects the patient\'s prescription setting', async () => {
      const { doc, patient, callId } = await endedCall();
      await NotificationSetting.create({ userId: patient.user._id, prescription: false });
      expect((await submitRx(doc.auth, callId, 'rx-1')).status).toBe(201);
      await drain();
      expect(await Notification.countDocuments({ userId: patient.user._id })).toBe(0);
    });
  });

  // ------------------------------------------------------- B.2 missed call
  describe('missed call -> doctor notice', () => {
    const ringing = async () => {
      const doc = await makeDoctor();
      const patient = await makePatient(50000);
      const out = await callService.start(asPatient(patient), { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
      return { doc, patient, callId: out.callId };
    };

    it('exactly one in-app notice with the callId, also when the job and the sweep both run, and on a retry', async () => {
      const { doc, patient, callId } = await ringing();
      const results = await Promise.all([callService.markMissed(callId), callService.markMissed(callId)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await callService.markMissed(callId)).toBe(false); // retry

      const events = await OutboxEvent.find({ type: 'call.missed_doctor_notice' }).lean();
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual({ userId: String(doc.user._id), callId });

      await drain();
      await drain();
      const notes = await Notification.find({ userId: doc.user._id }).lean();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ type: 'call', title: 'Missed call' });
      expect(notes[0].data).toEqual({ kind: 'call_missed', callId, outboxEventId: String(events[0]._id) });
      expect(notes[0].body).not.toContain(patient.user.name);
      expect(await Notification.countDocuments({ userId: patient.user._id })).toBe(0);
    });

    it('a retry after the status was saved but before the notice was queued still queues it once', async () => {
      const { doc, callId } = await ringing();
      // As if an earlier run had crashed between the update and the queueing.
      await Call.updateOne({ _id: callId }, { $set: { status: 'missed', endReason: 'doctor_missed', endedAt: new Date(), prescriptionStatus: 'not_required' } });
      expect(await callService.markMissed(callId)).toBe(false);
      expect(await callService.markMissed(callId)).toBe(false);
      const events = await OutboxEvent.find({ type: 'call.missed_doctor_notice' }).lean();
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual({ userId: String(doc.user._id), callId });
    });

    it('no notice for a rejected, cancelled or answered call', async () => {
      const a = await ringing();
      await callService.reject(asDoctor(a.doc), a.callId);
      const b = await ringing();
      await callService.cancel(asPatient(b.patient), b.callId);
      const c = await ringing();
      await callService.accept(asDoctor(c.doc), c.callId);
      for (const id of [a.callId, b.callId, c.callId]) expect(await callService.markMissed(id)).toBe(false);
      expect(await OutboxEvent.countDocuments({ type: 'call.missed_doctor_notice' })).toBe(0);
    });

    it('respects the doctor\'s call setting', async () => {
      const { doc, callId } = await ringing();
      await NotificationSetting.create({ userId: doc.user._id, call: false });
      expect(await callService.markMissed(callId)).toBe(true);
      await drain();
      expect(await Notification.countDocuments({ userId: doc.user._id })).toBe(0);
    });
  });
});
