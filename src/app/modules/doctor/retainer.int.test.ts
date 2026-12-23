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
import { RetainerPeriod } from './retainerPeriod.model';
import { IdempotencyKey } from '../idempotencyKey/idempotencyKey.model';
import { hashRequest } from '../../middleware/requireIdempotency';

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
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': start, 'retainerUsage.settlementPeriodStartedAt': start } });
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

    it('counters keep adding up across mode switches: switching never resets them', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false });
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      const periodStart = (await reloadDoctor(doc.doctor._id))!.retainerUsage.settlementPeriodStartedAt;
      expect(periodStart).toBeTruthy();
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600, 'retainerUsage.carriedOnlineSeconds': 7200, 'retainerUsage.thresholdNotifiedAt': new Date() } });
      await setMode(admin.auth, doc.doctor._id, 'commission');
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      const u = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
      expect(u.callSeconds).toBe(600);
      expect(u.carriedOnlineSeconds).toBe(7200);
      expect(u.thresholdNotifiedAt).toBeTruthy();
      // The settlement period is the same one: only a settle starts a new period.
      expect(u.settlementPeriodStartedAt!.getTime()).toBe(periodStart!.getTime());
      expect(await RetainerPeriod.countDocuments({})).toBe(0);
    });

    it('the old reset setting is gone: PlatformSetting rejects it', async () => {
      const admin = await adminAuth();
      const res = await request(app).put('/api/v1/admin/settings').set(admin.auth).send({ retainerCountersResetOnModeSwitch: true });
      expect(res.status).toBe(400);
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

  // ------------------------------------------------------------------ settle periods
  describe('settle period (POST /admin/doctors/:id/retainer-periods/settle, GET history)', () => {
    const DAY = 24 * HOUR;
    const settle = (auth: Record<string, string>, id: unknown, body: object, key = `settle-${Math.random()}`) =>
      request(app).post(`/api/v1/admin/doctors/${id}/retainer-periods/settle`).set(auth).set('Idempotency-Key', key).send(body);
    const paid = (over: object = {}) => ({
      amountPaidPaise: 2500000, paidAt: new Date(Date.now() - HOUR).toISOString(), note: 'December retainer, NEFT 123', ...over,
    });
    const session = (doctorId: unknown, start: number, hours: number) =>
      DoctorOnlineSession.create({ doctorId, startedAt: new Date(start), lastSeenAt: new Date(start + hours * HOUR), endedAt: new Date(start + hours * HOUR), isOpen: false, endReason: 'offline' });
    /** A retainer doctor (switched by the admin) whose segment and period began `hoursAgo` ago. */
    const retainerDoctor = async (adminHeaders: Record<string, string>, hoursAgo = 10) => {
      const doc = await makeDoctor({ online: false });
      await setMode(adminHeaders, doc.doctor._id, 'retainer');
      const start = new Date(Date.now() - hoursAgo * HOUR);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': start, 'retainerUsage.settlementPeriodStartedAt': start } });
      return { doc, start };
    };

    it('records the payment, snapshots the period, restarts the counters at zero, audits it, and shows history + lifetime', async () => {
      const admin = await adminAuth();
      const { doc, start } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 1500, 'retainerUsage.thresholdNotifiedAt': new Date() } });
      await session(doc.doctor._id, start.getTime() + HOUR, 2);

      const res = await settle(admin.auth, doc.doctor._id, paid());
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        doctorId: String(doc.doctor._id), callSeconds: 1500, callMinutes: 25, onlineSeconds: 7200, onlineHours: 2,
        amountPaidPaise: 2500000, note: 'December retainer, NEFT 123', settledBy: String(admin.user._id),
      });
      expect(new Date(res.body.data.periodStartedAt).getTime()).toBe(start.getTime());
      expect(res.body.data.thresholdNotifiedAt).toBeTruthy();

      const u = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
      expect(u).toMatchObject({ callSeconds: 0, carriedOnlineSeconds: 0, thresholdNotifiedAt: null });
      expect(u.settlementPeriodStartedAt!.getTime()).toBe(new Date(res.body.data.periodEndedAt).getTime());
      expect(u.periodStartedAt!.getTime()).toBe(start.getTime()); // the segment (mode) did not change

      const log = (await SettingChangeLog.findOne({ entityId: doc.doctor._id, field: 'retainerPeriod.settled' }).lean())!;
      expect(String(log.changedBy)).toBe(String(admin.user._id));
      expect(log.oldValue).toMatchObject({ callSeconds: 1500, onlineSeconds: 7200 });
      expect(log.newValue).toMatchObject({ retainerPeriodId: res.body.data.id, amountPaidPaise: 2500000 });

      const usage = (await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(admin.auth)).body.data;
      expect(usage).toMatchObject({
        callSeconds: 0, onlineSeconds: 0, crossed: { any: false }, thresholdNotifiedAt: null,
        lifetime: { callSeconds: 1500, callMinutes: 25, onlineSeconds: 7200, onlineHours: 2, settledPeriods: 1, amountPaidPaise: 2500000 },
        isOnlineNow: false,
      });
      expect(new Date(usage.lastOnlineAt).getTime()).toBe(start.getTime() + 3 * HOUR);

      const hist = await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/retainer-periods`).set(admin.auth);
      expect(hist.status).toBe(200);
      expect(hist.body.data).toHaveLength(1);
      expect(hist.body.meta).toMatchObject({ total: 1, page: 1 });
    });

    it('the next period counts only what happens after the settle; history is newest first; lifetime adds up', async () => {
      const admin = await adminAuth();
      const { doc, start } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      await session(doc.doctor._id, start.getTime() + HOUR, 2); // first period: 2 h
      const settledAt = new Date(Date.now() - 5 * HOUR);
      await retainerService.settlePeriod({ userId: String(admin.user._id), role: 'admin' }, String(doc.doctor._id), { amountPaidPaise: 100000, paidAt: settledAt }, settledAt);

      await session(doc.doctor._id, Date.now() - 3 * HOUR, 1); // second period: 1 h
      await Doctor.updateOne({ _id: doc.doctor._id }, { $inc: { 'retainerUsage.callSeconds': 300 } });
      const usage = await retainerService.getUsage(String(doc.doctor._id));
      expect(usage).toMatchObject({ callSeconds: 300, onlineSeconds: 3600 });
      expect(usage.periodStartedAt!.getTime()).toBe(settledAt.getTime());
      expect(usage.lifetime).toMatchObject({ callSeconds: 900, onlineSeconds: 3 * 3600, settledPeriods: 1, amountPaidPaise: 100000 });

      expect((await settle(admin.auth, doc.doctor._id, paid({ amountPaidPaise: 200000 }))).status).toBe(201);
      const hist = (await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/retainer-periods`).set(admin.auth)).body.data;
      expect(hist.map((p: { amountPaidPaise: number; callSeconds: number; onlineSeconds: number }) => [p.amountPaidPaise, p.callSeconds, p.onlineSeconds]))
        .toEqual([[200000, 300, 3600], [100000, 600, 7200]]);
      expect((await retainerService.getUsage(String(doc.doctor._id))).lifetime).toMatchObject({ callSeconds: 900, onlineSeconds: 3 * 3600, settledPeriods: 2, amountPaidPaise: 300000 });
    });

    it('a retainer call ending after the settle counts in the new period', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const { call } = await activeCall(doc);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 100 } });
      expect((await settle(admin.auth, doc.doctor._id, paid())).status).toBe(201);
      await talk(call, 125);
      await callService.finalize(String(call._id));
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(125);
      expect((await RetainerPeriod.findOne({}).lean())!.callSeconds).toBe(100);
    });

    it('the threshold notice re-arms for the new period', async () => {
      const admin = await adminAuth();
      const { doc } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 500 * 60 } });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ notified: 1 });
      expect((await settle(admin.auth, doc.doctor._id, paid())).status).toBe(201);
      expect(await retainerService.runThresholdCheck()).toMatchObject({ checked: 1, notified: 0 });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 500 * 60 } });
      expect(await retainerService.runThresholdCheck()).toMatchObject({ notified: 1 });
      const keys = (await OutboxEvent.find({ type: 'retainer.threshold_admin_notice' }).lean()).map((e) => e.dedupeKey);
      expect(new Set(keys).size).toBe(2);
    });

    it('refusals: commission 409, empty period 409, validation 400, unknown 404, admin only', async () => {
      const admin = await adminAuth();
      const commission = await makeDoctor({ online: false });
      await Doctor.updateOne({ _id: commission.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      expect((await settle(admin.auth, commission.doctor._id, paid())).status).toBe(409);

      const { doc } = await retainerDoctor(admin.auth);
      const empty = await settle(admin.auth, doc.doctor._id, paid());
      expect(empty.status).toBe(409);
      expect(empty.body.message).toMatch(/Nothing to settle/);

      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      for (const body of [
        paid({ amountPaidPaise: 1500.5 }),
        paid({ amountPaidPaise: 0 }),
        paid({ amountPaidPaise: '1500' }),
        paid({ paidAt: new Date(Date.now() + DAY).toISOString() }),
        paid({ paidAt: 'yesterday' }),
        paid({ note: '' }),
        paid({ callSeconds: 0 }),
        { paidAt: new Date().toISOString() },
      ]) {
        expect((await settle(admin.auth, doc.doctor._id, body)).status).toBe(400);
      }
      const noKey = await request(app).post(`/api/v1/admin/doctors/${doc.doctor._id}/retainer-periods/settle`).set(admin.auth).send(paid());
      expect(noKey.status).toBe(400);
      expect((await settle(admin.auth, new mongoose.Types.ObjectId(), paid())).status).toBe(404);
      expect((await settle(doc.auth, doc.doctor._id, paid())).status).toBe(403);
      expect((await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/retainer-periods`).set(doc.auth)).status).toBe(403);
      expect((await request(app).get(`/api/v1/admin/doctors/${new mongoose.Types.ObjectId()}/retainer-periods`).set(admin.auth)).status).toBe(404);
      expect(await RetainerPeriod.countDocuments({})).toBe(0);
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(600);
    });

    it('a retried request (same Idempotency-Key) replays the answer and settles once', async () => {
      const admin = await adminAuth();
      const { doc } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      const body = paid();
      const a = await settle(admin.auth, doc.doctor._id, body, 'same-key');
      const b = await settle(admin.auth, doc.doctor._id, body, 'same-key');
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(b.body.data.id).toBe(a.body.data.id);
      expect(await RetainerPeriod.countDocuments({})).toBe(1);
      // A double click with a fresh key finds an empty period.
      expect((await settle(admin.auth, doc.doctor._id, body)).status).toBe(409);
    });

    it('two concurrent settles of the same period: exactly one commits', async () => {
      const admin = await adminAuth();
      const { doc } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      const actor = { userId: String(admin.user._id), role: 'admin' };
      const input = { amountPaidPaise: 100000, paidAt: new Date(Date.now() - HOUR) };
      const results = await Promise.allSettled([
        retainerService.settlePeriod(actor, String(doc.doctor._id), input),
        retainerService.settlePeriod(actor, String(doc.doctor._id), input),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason.statusCode).toBe(409);
      expect(await RetainerPeriod.countDocuments({})).toBe(1);
      expect(await SettingChangeLog.countDocuments({ field: 'retainerPeriod.settled' })).toBe(1);
    });

    // ------------------------------------------ idempotency after a crash / expiry, stale period
    describe('the key survives a crash and the 24 h expiry; periodStartedAt guards a new key', () => {
      const ENDPOINT = 'POST /api/v1/admin/doctors/:id/retainer-periods/settle';
      const STALE = () => new Date(Date.now() - 6 * 60_000); // past the 5 min stale limit
      const keyDoc = (key: string) => IdempotencyKey.findOne({ key }).lean();
      /** The process died after the key was taken and before anything was answered. */
      const crashedKey = (userId: unknown, key: string, body: object, createdAt = STALE()) =>
        IdempotencyKey.create({ key, userId: String(userId), endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, body), createdAt });
      /** The process died after the transaction committed and before the key was settled. */
      const unsettle = (key: string, createdAt = STALE()) =>
        IdempotencyKey.updateOne({ key }, { $unset: { statusCode: 1, responseBody: 1 }, $set: { createdAt } });
      const worked = (id: unknown, seconds = 600) => Doctor.updateOne({ _id: id }, { $inc: { 'retainerUsage.callSeconds': seconds } });

      it('the stored endpoint and hash are the ones these tests rebuild; usage exposes periodStartedAt', async () => {
        const admin = await adminAuth();
        const { doc, start } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const usage = (await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(admin.auth)).body.data;
        expect(new Date(usage.periodStartedAt).getTime()).toBe(start.getTime());
        const body = paid({ periodStartedAt: usage.periodStartedAt });
        expect((await settle(admin.auth, doc.doctor._id, body, 'probe')).status).toBe(201);
        const probe = (await keyDoc('probe'))!;
        expect(String(probe.userId)).toBe(String(admin.user._id));
        expect(probe).toMatchObject({ endpoint: ENDPOINT, requestHash: hashRequest(ENDPOINT, body) });
        expect(await RetainerPeriod.findOne({}).lean()).toMatchObject({ idempotencyKey: 'probe', requestHash: hashRequest(ENDPOINT, body) });
      });

      it('crash BEFORE commit: request_in_progress for 5 min, then the retry settles once', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const body = paid();
        await crashedKey(admin.user._id, 'k-pre', body, new Date(Date.now() - 60_000));
        const early = await settle(admin.auth, doc.doctor._id, body, 'k-pre');
        expect(early.status).toBe(409);
        expect(early.body.meta.code).toBe('request_in_progress');
        await IdempotencyKey.updateOne({ key: 'k-pre' }, { $set: { createdAt: STALE() } });
        const retry = await settle(admin.auth, doc.doctor._id, body, 'k-pre');
        expect(retry.status).toBe(201);
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
        expect((await keyDoc('k-pre'))!.statusCode).toBe(201);
        expect((await settle(admin.auth, doc.doctor._id, body, 'k-pre')).body).toEqual(retry.body);
      });

      it('crash AFTER commit: under 5 min request_in_progress; then the SAME period as 201, even after the doctor worked again', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const body = paid();
        const first = await settle(admin.auth, doc.doctor._id, body, 'k-post');
        expect(first.status).toBe(201);
        await worked(doc.doctor._id, 300); // the new period is not empty: a re-run would settle it
        await unsettle('k-post', new Date());
        expect((await settle(admin.auth, doc.doctor._id, body, 'k-post')).body.meta.code).toBe('request_in_progress');
        await unsettle('k-post');
        const retry = await settle(admin.auth, doc.doctor._id, body, 'k-post');
        expect(retry.status).toBe(201);
        expect(retry.headers['idempotent-replayed']).toBe('true');
        expect(retry.body.data).toEqual(first.body.data);
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
        expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(300);
      });

      it('same key after the 24 h record expired: that period; a different body is key reuse', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const body = paid();
        const first = await settle(admin.auth, doc.doctor._id, body, 'k-old');
        await worked(doc.doctor._id, 300);
        await IdempotencyKey.deleteOne({ key: 'k-old' }); // the TTL index removed it
        const again = await settle(admin.auth, doc.doctor._id, body, 'k-old');
        expect(again.status).toBe(201);
        expect(again.body.data.id).toBe(first.body.data.id);
        await IdempotencyKey.deleteOne({ key: 'k-old' });
        const other = await settle(admin.auth, doc.doctor._id, { ...body, amountPaidPaise: 1 }, 'k-old');
        expect(other.status).toBe(409);
        expect(other.body.meta.code).toBe('idempotency_key_reused');
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
      });

      it('two simultaneous retries of a stale key: one runs, one period', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const body = paid();
        await crashedKey(admin.user._id, 'k-race', body);
        const results = await Promise.all([1, 2, 3].map(() => settle(admin.auth, doc.doctor._id, body, 'k-race')));
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
        expect(await SettingChangeLog.countDocuments({ field: 'retainerPeriod.settled' })).toBe(1);
        const id = String((await RetainerPeriod.findOne({}).lean())!._id);
        for (const r of results) {
          if (r.status === 201) expect(r.body.data.id).toBe(id);
          else expect(r.body.meta.code).toBe('request_in_progress');
        }
        expect(results.some((r) => r.status === 201)).toBe(true);
      });

      it('the unique key index catches a run that slipped past the lookup: rolled back, the existing period returned', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const body = paid();
        const first = await settle(admin.auth, doc.doctor._id, body, 'k-clash');
        await worked(doc.doctor._id, 300);
        await unsettle('k-clash');
        const spy = jest.spyOn(retainerService, 'replayByKey').mockResolvedValueOnce(null);
        const retry = await settle(admin.auth, doc.doctor._id, body, 'k-clash');
        spy.mockRestore();
        expect(retry.status).toBe(201);
        expect(retry.body.data.id).toBe(first.body.data.id);
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
        expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(300); // the new period untouched
      });

      it('a NEW key with the old periodStartedAt, after the doctor worked in the new period: 409 period_changed, nothing changes', async () => {
        const admin = await adminAuth();
        const { doc, start } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        const seen = start.toISOString();
        expect((await settle(admin.auth, doc.doctor._id, paid({ periodStartedAt: seen }))).status).toBe(201);
        await worked(doc.doctor._id, 300);
        const before = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
        const again = await settle(admin.auth, doc.doctor._id, paid({ periodStartedAt: seen }), 'a-new-key');
        expect(again.status).toBe(409);
        expect(again.body.meta.code).toBe('period_changed');
        expect(await RetainerPeriod.countDocuments({})).toBe(1);
        expect(await SettingChangeLog.countDocuments({ field: 'retainerPeriod.settled' })).toBe(1);
        const after = (await reloadDoctor(doc.doctor._id))!.retainerUsage;
        expect(after.callSeconds).toBe(300);
        expect(after.settlementPeriodStartedAt!.getTime()).toBe(before.settlementPeriodStartedAt!.getTime());
        expect(await keyDoc('a-new-key')).toBeNull(); // released: the admin may retry after a refresh
        // With the current start it settles.
        const current = before.settlementPeriodStartedAt!.toISOString();
        expect((await settle(admin.auth, doc.doctor._id, paid({ periodStartedAt: current }))).status).toBe(201);
      });

      it('old clients that do not send periodStartedAt settle as before; an invalid one is 400', async () => {
        const admin = await adminAuth();
        const { doc } = await retainerDoctor(admin.auth);
        await worked(doc.doctor._id);
        expect((await settle(admin.auth, doc.doctor._id, paid({ periodStartedAt: 'last month' }))).status).toBe(400);
        const res = await settle(admin.auth, doc.doctor._id, paid());
        expect(res.status).toBe(201);
        await worked(doc.doctor._id, 300);
        expect((await settle(admin.auth, doc.doctor._id, paid())).status).toBe(201); // no guard without the field
        expect(await RetainerPeriod.countDocuments({})).toBe(2);
      });
    });

    it('settled periods are append-only', async () => {
      const admin = await adminAuth();
      const { doc } = await retainerDoctor(admin.auth);
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.callSeconds': 600 } });
      await settle(admin.auth, doc.doctor._id, paid());
      await expect(RetainerPeriod.updateOne({}, { $set: { amountPaidPaise: 1 } })).rejects.toThrow(/append-only/);
      await expect(RetainerPeriod.deleteMany({})).rejects.toThrow(/append-only/);
    });
  });

  // ------------------------------------------------------------------ inactivity alert
  describe('inactivity alert', () => {
    const DAY = 24 * HOUR;
    const daysFromNow = (n: number) => new Date(Date.now() + n * DAY);
    const drainAll = (at: Date) => outboxService.drain(outboxHandlers, { now: new Date(at.getTime() + 1000) });

    it('a retainer doctor offline for 7 days (default) notifies every active admin ONCE', async () => {
      const a1 = await adminAuth();
      const a2 = await adminAuth();
      const doc = await makeDoctor({ online: false });
      await setMode(a1.auth, doc.doctor._id, 'retainer');

      expect(await retainerService.runInactivityCheck(daysFromNow(6))).toMatchObject({ checked: 1, notified: 0 });
      expect(await retainerService.runInactivityCheck(daysFromNow(8))).toMatchObject({ notified: 1 });
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.inactivityNotifiedAt).toBeTruthy();
      const events = await OutboxEvent.find({ type: 'retainer.inactivity_admin_notice' }).lean();
      expect(events.map((e) => (e.payload as { userId: string }).userId).sort()).toEqual([String(a1.user._id), String(a2.user._id)].sort());
      expect(events[0].payload).toMatchObject({ doctorId: String(doc.doctor._id), inactiveDays: 8, alertDays: 7, lastOnlineAt: null });

      // once per stretch
      expect(await retainerService.runInactivityCheck(daysFromNow(30))).toMatchObject({ checked: 0, notified: 0 });

      await drainAll(daysFromNow(30));
      const note = (await Notification.findOne({ userId: a1.user._id }).lean())!;
      expect(note).toMatchObject({ type: 'system', title: 'Retainer doctor inactive' });
      expect(note.body).toMatch(/has not been online for 8 days \(never online\)/);
      // counters untouched
      expect((await reloadDoctor(doc.doctor._id))!.retainerUsage.callSeconds).toBe(0);
    });

    it('measured from the later of last online and the switch to retainer', async () => {
      await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const lastEnd = Date.now() - 10 * DAY;
      await DoctorOnlineSession.create({ doctorId: doc.doctor._id, startedAt: new Date(lastEnd - HOUR), lastSeenAt: new Date(lastEnd), endedAt: new Date(lastEnd), isOpen: false, endReason: 'offline' });
      await Doctor.updateOne({ _id: doc.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': new Date(Date.now() - 2 * DAY) } });

      expect(await retainerService.runInactivityCheck()).toMatchObject({ notified: 0 });
      expect(await retainerService.runInactivityCheck(daysFromNow(6))).toMatchObject({ notified: 1 });
      const ev = (await OutboxEvent.findOne({ type: 'retainer.inactivity_admin_notice' }).lean())!;
      expect(ev.payload).toMatchObject({ inactiveDays: 8, lastOnlineAt: new Date(lastEnd).toISOString() });
    });

    it('an online doctor is not inactive; coming online re-arms the alert for the next stretch', async () => {
      await adminAuth();
      const doc = await makeDoctor({ online: false });
      const admin = await adminAuth();
      await setMode(admin.auth, doc.doctor._id, 'retainer');
      const id = String(doc.doctor._id);

      await presenceService.goOnline(String(doc.user._id));
      expect(await retainerService.runInactivityCheck(daysFromNow(30))).toMatchObject({ checked: 1, notified: 0 });
      await presenceService.goOffline(id);
      expect(await retainerService.runInactivityCheck(daysFromNow(30))).toMatchObject({ notified: 1 });

      // Comes online (a new session) -> re-armed; a second stretch notifies again.
      await onlineSessionService.open(id, daysFromNow(40));
      expect((await reloadDoctor(id))!.retainerUsage.inactivityNotifiedAt).toBeNull();
      await onlineSessionService.close(id, daysFromNow(41), 'offline');
      expect(await retainerService.runInactivityCheck(daysFromNow(45))).toMatchObject({ notified: 0 });
      expect(await retainerService.runInactivityCheck(daysFromNow(49))).toMatchObject({ notified: 1 });
      expect(await OutboxEvent.countDocuments({ type: 'retainer.inactivity_admin_notice' })).toBe(4); // 2 admins x 2 stretches
    });

    it('the number of days comes from settings; commission doctors are never checked', async () => {
      await adminAuth();
      await PlatformSetting.updateOne({}, { $set: { retainerInactivityAlertDays: 2 } });
      const ret = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await Doctor.updateOne({ _id: ret.doctor._id }, { $set: { 'retainerUsage.periodStartedAt': new Date() } });
      await makeDoctor({ online: false });
      expect(await retainerService.runInactivityCheck(daysFromNow(1))).toMatchObject({ checked: 1, notified: 0 });
      expect(await retainerService.runInactivityCheck(daysFromNow(3))).toMatchObject({ checked: 1, notified: 1 });
    });

    it('usage shows lastOnlineAt and isOnlineNow', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const before = (await request(app).get(`/api/v1/admin/doctors/${doc.doctor._id}/usage`).set(admin.auth)).body.data;
      expect(before).toMatchObject({ lastOnlineAt: null, isOnlineNow: false, thresholds: { inactivityDays: 7 }, inactivityNotifiedAt: null });
      await presenceService.goOnline(String(doc.user._id));
      const list = (await request(app).get('/api/v1/admin/doctors/usage').set(admin.auth)).body.data;
      expect(list[0]).toMatchObject({ isOnlineNow: true, lifetime: { settledPeriods: 0 } });
      expect(list[0].lastOnlineAt).toBeTruthy();
    });
  });

  // ------------------------------------------------------------------ rates
  describe('admin-set rates (every doctor, client decision 2026-12-15)', () => {
    const adminRates = (auth: Record<string, string>, id: unknown, body: object) =>
      request(app).put(`/api/v1/admin/doctors/${id}/rates`).set(auth).send(body);
    const doctorRates = (auth: Record<string, string>, body: object) =>
      request(app).put('/api/v1/doctor/rates').set(auth).send(body);

    it('a retainer doctor cannot set their own rates either (403 pointing at rate requests)', async () => {
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      const res = await doctorRates(doc.auth, { consultationRateDayPaise: 9900, consultationRateNightPaise: 9900 });
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('POST /doctor/rate-requests');
      expect(await reloadDoctor(doc.doctor._id)).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(0);
    });

    it('the admin sets them, audited; new calls snapshot the admin rate', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ payoutMode: 'retainer' });
      const res = await adminRates(admin.auth, doc.doctor._id, { consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ id: String(doc.doctor._id), consultationRateDayPaise: 4000, consultationRateNightPaise: 6000, changed: true });

      const logs = await SettingChangeLog.find({ entityId: doc.doctor._id }).lean();
      expect(logs.map((l) => [l.field, l.oldValue, l.newValue]).sort()).toEqual([
        ['consultationRateDayPaise', 1500, 4000], ['consultationRateNightPaise', 2500, 6000],
      ]);
      expect(logs.every((l) => String(l.changedBy) === String(admin.user._id))).toBe(true);

      const again = await adminRates(admin.auth, doc.doctor._id, { consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      expect(again.body.data.changed).toBe(false);
      expect(await SettingChangeLog.countDocuments({ entityId: doc.doctor._id })).toBe(2);

      const { call } = await activeCall(doc);
      expect(call.ratePaisePerMin).toBe(4000);
    });

    it('the admin sets a COMMISSION doctor\'s rates too (no more 409), audited', async () => {
      const admin = await adminAuth();
      const commission = await makeDoctor({ online: false });
      const res = await adminRates(admin.auth, commission.doctor._id, { consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      expect(res.status).toBe(200);
      expect(await reloadDoctor(commission.doctor._id)).toMatchObject({ consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      const logs = await SettingChangeLog.find({ entityId: commission.doctor._id }).lean();
      expect(logs).toHaveLength(2);
      expect(logs.every((l) => String(l.changedBy) === String(admin.user._id))).toBe(true);
    });

    it('refusals: invalid body 400, unknown 404, admin only', async () => {
      const admin = await adminAuth();
      const ok = { consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 };
      const ret = await makeDoctor({ online: false, payoutMode: 'retainer' });
      for (const body of [
        { consultationRateDayPaise: 40.5, consultationRateNightPaise: 6000 },
        { consultationRateDayPaise: 0, consultationRateNightPaise: 6000 },
        { consultationRateDayPaise: 4000 },
        { ...ok, commissionPercent: 0 },
      ]) {
        expect((await adminRates(admin.auth, ret.doctor._id, body)).status).toBe(400);
      }
      expect((await adminRates(admin.auth, new mongoose.Types.ObjectId(), ok)).status).toBe(404);
      expect((await adminRates(ret.auth, ret.doctor._id, ok)).status).toBe(403);
      expect((await request(app).put(`/api/v1/admin/doctors/${ret.doctor._id}/rates`).send(ok)).status).toBe(401);
      expect(await reloadDoctor(ret.doctor._id)).toMatchObject({ consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 });
    });

    it('a switch to commission keeps the admin-set rates; the doctor still cannot set them directly', async () => {
      const admin = await adminAuth();
      const doc = await makeDoctor({ online: false, payoutMode: 'retainer' });
      await adminRates(admin.auth, doc.doctor._id, { consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      await setMode(admin.auth, doc.doctor._id, 'commission');
      expect(await reloadDoctor(doc.doctor._id)).toMatchObject({ consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
      const res = await doctorRates(doc.auth, { consultationRateDayPaise: 3000, consultationRateNightPaise: 5000 });
      expect(res.status).toBe(403);
      expect(await reloadDoctor(doc.doctor._id)).toMatchObject({ consultationRateDayPaise: 4000, consultationRateNightPaise: 6000 });
    });
  });
});
