// Retainer doctors (client meeting 2026-12-15). Real replica set; Agora, FCM, queues and Redis
// are doubles (FakeRedis has a controllable clock for presence expiry).
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  Doubles, installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Call } from '../call/call.model';
import { callService } from '../call/call.service';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { walletService } from '../wallet/wallet.service';
import { SettingChangeLog } from '../settingChangeLog/settingChangeLog.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import { presenceService } from '../presence/presence.service';
import { DoctorOnlineSession } from '../presence/onlineSession.model';
import { onlineSessionService } from '../presence/onlineSession.service';
import { Doctor } from './doctor.model';
import { retainerService } from './retainer.service';

describe('Retainer doctors', () => {
  useTestDb();
  let d: Doubles;
  beforeEach(async () => {
    d = installDoubles();
    await makeSettings();
  });
  afterAll(removeDoubles);

  const HOUR = 3600_000;

  const adminAuth = async () => {
    const u = await User.create({
      name: 'Admin', email: `ret-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin',
    });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const setMode = (auth: Record<string, string>, id: unknown, payoutMode: string) =>
    request(app).put(`/api/v1/admin/doctors/${id}/payout-mode`).set(auth).send({ payoutMode });
  const reloadDoctor = (id: unknown) => Doctor.findById(id).lean();

  const activeCall = async (doc: Awaited<ReturnType<typeof makeDoctor>>, balance = 50000) => {
    const patient = await makePatient(balance);
    const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
    await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
    return { patient, call: (await Call.findById(out.callId).lean())! };
  };

  // ------------------------------------------------------------------ money at call end
  describe('call end', () => {
    it('retainer call: patient is charged, NO earning row, talk time counted in the same transaction', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const { patient, call } = await activeCall(doc);
      expect(call.payoutModeSnapshot).toBe('retainer');
      await talk(call, 125);
      expect(await callService.finalize(String(call._id))).toBe('billed');

      expect(await Call.findById(call._id).lean()).toMatchObject({ billedMinutes: 3, grossPaise: 4500 });
      expect(await walletService.getBalance(patient.user._id)).toBe(50000 - 4500);
      expect(await DoctorEarning.countDocuments({})).toBe(0);
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(125);
    });

    it('a free short retainer call counts its talk time too, and writes no money', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const { call } = await activeCall(doc);
      await talk(call, 59);
      expect(await callService.finalize(String(call._id))).toBe('free');
      expect(await WalletLedger.countDocuments({ type: 'call_charge' })).toBe(0);
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(59);
    });

    it('the mode SNAPSHOTTED at start decides: switched to commission mid-call still pays no earning', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const { call } = await activeCall(doc);
      expect((await setMode(admin.auth, doc.doctor._id, 'commission')).status).toBe(200);
      await talk(call, 90);
      await callService.finalize(String(call._id));
      expect(await DoctorEarning.countDocuments({})).toBe(0);
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(90);
    });

    it('switched to retainer mid-call: the commission call still earns, and is not counted as retainer time', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor();
      const { call } = await activeCall(doc);
      expect(call.payoutModeSnapshot).toBe('commission');
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      await talk(call, 60);
      await callService.finalize(String(call._id));
      expect(await DoctorEarning.findOne({ callId: call._id }).lean()).toMatchObject({ grossPaise: 1500, commissionPaise: 300, netPaise: 1200 });
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(0);
    });

    it('after the admin switches to commission, new calls bill normally with the 20% commission', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      await setMode(admin.auth, doc.doctor._id, 'commission');
      const { call } = await activeCall(doc);
      expect(call).toMatchObject({ payoutModeSnapshot: 'commission', commissionPercentSnapshot: 20 });
      await talk(call, 61);
      await callService.finalize(String(call._id));
      expect(await DoctorEarning.findOne({ callId: call._id }).lean()).toMatchObject({ grossPaise: 3000, commissionPaise: 600, netPaise: 2400, status: 'held' });
    });

    it('a call created before the snapshot existed falls back to the doctor\'s current mode', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const { call } = await activeCall(doc);
      await Call.collection.updateOne({ _id: call._id }, { $unset: { payoutModeSnapshot: '' } });
      await talk(call, 60);
      await callService.finalize(String(call._id));
      expect(await DoctorEarning.countDocuments({})).toBe(0);
    });

    it('a retainer doctor cannot withdraw (message, not an error)', async () => {
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { preferredPayout: 'upi', upiId: 'dr@upi' } });
      const res = await request(app).post('/api/v1/doctor/withdrawals').set(doc.auth).set('Idempotency-Key', `k-${Math.random()}`).send({ amountPaise: 10000 });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ created: false, reason: 'retainer' });
    });
  });

  // ------------------------------------------------------------------ online sessions
  describe('online sessions', () => {
    it('going online opens ONE session; going offline closes it', async () => {
      const doc = await makeDoctor({ online: false });
      const id = String(doc.doctor._id);
      await presenceService.goOnline(String(doc.user._id));
      await presenceService.goOnline(String(doc.user._id)); // second device: still one session
      expect(await DoctorOnlineSession.countDocuments({ doctorId: id, isOpen: true })).toBe(1);
      await presenceService.goOffline(id);
      const s = (await DoctorOnlineSession.findOne({ doctorId: id }).lean())!;
      expect(s).toMatchObject({ isOpen: false, endReason: 'offline' });
      expect(s.endedAt!.getTime()).toBeGreaterThanOrEqual(s.startedAt.getTime());
    });

    it('a crashed app does not leave the session open: the sweep closes it at lastSeenAt', async () => {
      const doc = await makeDoctor({ online: false });
      const id = String(doc.doctor._id);
      await presenceService.goOnline(String(doc.user._id));

      // Sweep while alive: lastSeenAt advances.
      const t1 = new Date(Date.now() + 60_000);
      expect(await onlineSessionService.sweep(presenceService.isOnline, t1)).toMatchObject({ extended: 1, closed: 0 });
      expect((await DoctorOnlineSession.findOne({ doctorId: id }).lean())!.lastSeenAt.getTime()).toBe(t1.getTime());

      // Heartbeats stop; the key expires.
      d.redis.advance(91);
      expect(await onlineSessionService.sweep(presenceService.isOnline, new Date(Date.now() + 10 * HOUR))).toMatchObject({ closed: 1 });
      const s = (await DoctorOnlineSession.findOne({ doctorId: id }).lean())!;
      expect(s).toMatchObject({ isOpen: false, endReason: 'expired' });
      expect(s.endedAt!.getTime()).toBe(t1.getTime()); // not the 10 hours later
    });

    it('the presence sweep runs the session sweep', async () => {
      const doc = await makeDoctor({ online: false });
      await presenceService.goOnline(String(doc.user._id));
      d.redis.advance(91);
      const stats = await presenceService.runPresenceSweep();
      expect(stats.sessions).toMatchObject({ closed: 1 });
      expect(await DoctorOnlineSession.countDocuments({ isOpen: true })).toBe(0);
    });

    it('a heartbeat after the key expired reopens a session and the cache; a live heartbeat writes nothing', async () => {
      const doc = await makeDoctor({ online: false });
      const id = String(doc.doctor._id);
      await presenceService.goOnline(String(doc.user._id));
      expect(await presenceService.renew(id)).toEqual({ revived: false });
      expect(await DoctorOnlineSession.countDocuments({ doctorId: id })).toBe(1);

      d.redis.advance(91);
      await presenceService.runPresenceSweep(); // closes the session, clears the cache
      expect((await reloadDoctor(id))!.isOnline).toBe(false);

      expect(await presenceService.renew(id)).toEqual({ revived: true });
      expect(await DoctorOnlineSession.countDocuments({ doctorId: id, isOpen: true })).toBe(1);
      expect(await DoctorOnlineSession.countDocuments({ doctorId: id })).toBe(2);
      expect((await reloadDoctor(id))!.isOnline).toBe(true);
    });

    it('online seconds are clipped to the window; an open session counts only to lastSeenAt', async () => {
      const doc = await makeDoctor({ online: false });
      const base = Date.UTC(2026, 0, 1);
      await DoctorOnlineSession.create([
        { doctorId: doc.doctor._id, startedAt: new Date(base), lastSeenAt: new Date(base + 2 * HOUR), endedAt: new Date(base + 2 * HOUR), isOpen: false, endReason: 'offline' },
        { doctorId: doc.doctor._id, startedAt: new Date(base + 5 * HOUR), lastSeenAt: new Date(base + 6 * HOUR), isOpen: true },
      ]);
      const secs = (from: number, to: number) =>
        onlineSessionService.onlineSecondsBetween(doc.doctor._id, new Date(base + from * HOUR), new Date(base + to * HOUR));
      expect(await secs(0, 24)).toBe(3 * 3600);
      expect(await secs(1, 24)).toBe(2 * 3600); // first session clipped at the start
      expect(await secs(0, 1)).toBe(3600);
      expect(await secs(2, 5)).toBe(0);
      expect(await secs(5.5, 24)).toBe(1800);
    });
  });

  // ------------------------------------------------------------------ periods, audit, reset
  describe('mode changes', () => {
    const addSession = (doctorId: unknown, start: Date, hours: number) =>
      DoctorOnlineSession.create({ doctorId, startedAt: start, lastSeenAt: new Date(start.getTime() + hours * HOUR), endedAt: new Date(start.getTime() + hours * HOUR), isOpen: false, endReason: 'offline' });

    it('every mode change is audited; leaving retainer folds the period online time into the carry', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false });
      expect((await setMode(admin.auth, doc.doctor._id, 'retainer')).status).toBe(200);
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.periodStartedAt).toBeTruthy();
      // Pretend the period began 10 h ago, with 2 h online inside it and 1 h before it.
      const start = new Date(Date.now() - 10 * HOUR);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': start } });
      await addSession(doc.doctor._id, new Date(start.getTime() + HOUR), 2);
      await addSession(doc.doctor._id, new Date(start.getTime() - 2 * HOUR), 1);

      expect((await setMode(admin.auth, doc.doctor._id, 'commission')).status).toBe(200);
      const after = (await reloadDoctor(doc.doctor._id))!;
      expect(after.retainerUsage.periodStartedAt).toBeNull();
      expect(after.retainerUsage.carriedOnlineSeconds).toBe(2 * 3600);

      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id, field: 'payoutMode' }).sort({ changedAt: 1 }).lean();
      expect(logs.map((l) => [l.oldValue, l.newValue])).toEqual([['commission', 'retainer'], ['retainer', 'commission']]);
      expect(logs.every((l) => String(l.changedBy) === String(admin.user._id))).toBe(true);
    });

    it('reset = false (default): a new retainer period keeps the earlier counters', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600, 'retainerUsage.carriedOnlineSeconds': 7200 } });
      await setMode(admin.auth, doc.doctor._id, 'commission');
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      const u = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
      expect(u).toMatchObject({ callSeconds: 600, carriedOnlineSeconds: 7200 });
      expect(await SettingChangeLog.countDocuments({ field: 'retainerUsage.reset' })).toBe(0);
    });

    it('reset = true: a new retainer period restarts the counters, and the old values are kept in the audit', async () => {
      const admin = await adminAuth();
      await PlatformSetting.updateOne({}, { $set: { retainerCountersResetOnModeSwitch: true } });
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600, 'retainerUsage.carriedOnlineSeconds': 7200, 'retainerUsage.thresholdNotifiedAt': new Date() } });
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      const u = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
      expect(u).toMatchObject({ callSeconds: 0, carriedOnlineSeconds: 0, thresholdNotifiedAt: null });
      const log = (await SettingChangeLog.findOne({ field: 'retainerUsage.reset' }).lean())!;
      expect(log.oldValue).toMatchObject({ callSeconds: 600, carriedOnlineSeconds: 7200 });
    });

    it('a doctor on retainer before tracking existed uses the last audited switch as the period start', async () => {
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const switchedAt = new Date(Date.now() - 10 * HOUR);
      await SettingChangeLog.create({ entityType: 'doctor', entityId: doc.doctor._id, field: 'payoutMode', oldValue: 'commission', newValue: 'retainer', changedBy: new mongoose.Types.ObjectId(), changedAt: switchedAt });
      await addSession(doc.doctor._id, new Date(switchedAt.getTime() - 5 * HOUR), 7); // 2 h fall inside
      const usage = await retainerService.getUsage(String(doc.doctor._id));
      expect(usage.periodStartedAt!.getTime()).toBe(switchedAt.getTime());
      expect(usage.onlineSeconds).toBe(2 * 3600);
    });
  });

  // ------------------------------------------------------------------ thresholds
  describe('threshold notification', () => {
    const drainAll = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000) });

    it('crossing the call-minute threshold notifies every active admin ONCE, through the outbox', async () => {
      const a1 = await adminAuth();
      const a2 = await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 499 * 60 } });

      expect(await retainerService.runThresholdCheck()).toMatchObject({ checked: 1, notified: 0 });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $inc: { 'retainerUsage.callSeconds': 60 } });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ notified: 1 });
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.thresholdNotifiedAt).toBeTruthy();

      const events = await OutboxEvent.find({ type: 'retainer.threshold_admin_notice' }).lean();
      expect(events.map((e) => (e.payload as { userId: string }).userId).sort()).toEqual([String(a1.user._id), String(a2.user._id)].sort());
      expect(events[0].payload).toMatchObject({ callMinutes: 500, crossed: { callMinutes: true, onlineHours: false } });

      await drainAll();
      const notes = await Notification.find({ userId: a1.user._id }).lean();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ type: 'system', title: 'Retainer doctor reached a threshold' });
      expect(notes[0].body).toMatch(/500 call minutes/);

      // never again while stamped
      await Doctor.updateOne({ _id: doc.doctor._id }, { $inc: { 'retainerUsage.callSeconds': 6000 } });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ checked: 0, notified: 0 });
      expect(await OutboxEvent.countDocuments({ type: 'retainer.threshold_admin_notice' })).toBe(2);
    });

    it('the online-hours threshold comes from settings (not hardcoded)', async () => {
      await adminAuth();
      await PlatformSetting.updateOne({}, { $set: { retainerOnlineHoursThreshold: 3 } });
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const start = new Date(Date.now() - 10 * HOUR);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': start } });
      await DoctorOnlineSession.create({ doctorId: doc.doctor._id, startedAt: new Date(start.getTime() + HOUR), lastSeenAt: new Date(start.getTime() + 4 * HOUR), endedAt: new Date(start.getTime() + 4 * HOUR), isOpen: false, endReason: 'expired' });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ notified: 1 });
      const ev = (await OutboxEvent.findOne({ type: 'retainer.threshold_admin_notice' }).lean())!;
      expect(ev.payload).toMatchObject({ onlineHours: 3, crossed: { onlineHours: true, callMinutes: false } });
    });

    it('two overlapping runs notify once', async () => {
      await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 * 60 } });
      const [r1, r2] = await Promise.all([retainerService.runThresholdCheck(), retainerService.runThresholdCheck()]);
      expect(r1.notified + r2.notified).toBe(1);
      expect(await OutboxEvent.countDocuments({ type: 'retainer.threshold_admin_notice' })).toBe(1);
    });

    it('commission doctors are never checked', async () => {
      await adminAuth();
      const doc = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 10_000 * 60 } });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ checked: 0, notified: 0 });
    });
  });

  // ------------------------------------------------------------------ admin endpoints
  describe('GET /admin/doctors/usage and /:id/usage', () => {
    it('lists retainer doctors by default with minutes and online hours', async () => {
      const admin = await adminAuth();
      const ret = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: ret.doctor._id }, { $set: { 'retainerUsage.callSeconds': 125, 'retainerUsage.carriedOnlineSeconds': 5400 } });

      const res = await request(app).get('/api/v1/admin/doctors/usage').set(admin.auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({
        doctorId: String(ret.doctor._id), name: ret.user.name, payoutMode: 'retainer',
        callSeconds: 125, callMinutes: 2, onlineSeconds: 5400, onlineHours: 1.5,
        thresholds: { callMinutes: 500, onlineHours: 720 }, crossed: { any: false }, thresholdNotifiedAt: null,
      });
      expect(res.body.meta).toMatchObject({ total: 1 });

      const all = await request(app).get('/api/v1/admin/doctors/usage').query({ payoutMode: 'all' }).set(admin.auth);
      expect(all.body.meta.total).toBe(2);
      expect((await request(app).get('/api/v1/admin/doctors/usage').query({ payoutMode: 'x' }).set(admin.auth)).status).toBe(400);
    });

    it('one doctor: any mode; 404 unknown; admin only', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false });
      const one = await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(admin.auth);
      expect(one.status).toBe(200);
      expect(one.body.data).toMatchObject({ payoutMode: 'commission', periodStartedAt: null, callMinutes: 0, onlineHours: 0 });
      expect((await request(app).get(`/api/v1/admin/doctors/${new mongoose.Types.ObjectId()}/usage`).set(admin.auth)).status).toBe(404);
      expect((await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(doc.auth)).status).toBe(403);
      expect((await request(app).get('/api/v1/admin/doctors/usage')).status).toBe(401);
    });
  });
});
