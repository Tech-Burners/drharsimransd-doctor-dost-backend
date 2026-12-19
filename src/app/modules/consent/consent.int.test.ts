// Recording consent (decision 47). Real replica set; Redis, Agora, FCM and realtime are doubles.
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import {
  Doubles, installDoubles, makeDoctor, makePatient, makeSettings, removeDoubles,
} from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Doctor } from '../doctor/doctor.model';
import { Call } from '../call/call.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { presenceService } from '../presence/presence.service';
import { UserConsent } from './consent.model';

type Auth = Record<string, string>;

describe('Recording consent', () => {
  useTestDb();
  let d: Doubles;
  beforeEach(async () => {
    d = installDoubles();
    await makeSettings();
  });
  afterAll(() => removeDoubles());

  const give = (auth: Auth, body: object) => request(app).post('/api/v1/users/me/consents').set(auth).send(body);
  const mine = (auth: Auth) => request(app).get('/api/v1/users/me/consents').set(auth);
  const startCall = (auth: Auth, doctorId: unknown, key = `k-${Math.random()}`) =>
    request(app).post('/api/v1/calls').set(auth).set('Idempotency-Key', key).send({ doctorId: String(doctorId) });
  const goOnline = (auth: Auth) => request(app).put('/api/v1/doctor/availability').set(auth).send({ isOnline: true });
  const withPayout = (doctorId: unknown) =>
    Doctor.updateOne({ _id: doctorId }, { preferredPayout: 'upi', upiId: 'asha@upi' });

  it('records consent with history; the latest current version counts', async () => {
    const p = await makePatient(100000, { consent: false });
    let res = await mine(p.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.recording).toEqual({ currentVersion: '1', acceptedVersion: null, acceptedAt: null, isCurrent: false });

    const acceptedAt = new Date(Date.now() - 60_000).toISOString();
    res = await give(p.auth, { type: 'recording', version: '1', acceptedAt });
    expect(res.status).toBe(201);
    expect(res.body.data.consent).toMatchObject({ type: 'recording', version: '1', acceptedAt });
    expect(res.body.data.recording.isCurrent).toBe(true);

    await give(p.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() });
    res = await mine(p.auth);
    expect(res.body.data.history).toHaveLength(2);
    const row = await UserConsent.findOne({ userId: p.user._id });
    expect(row?.userAgent).toBeDefined();
  });

  it('validates the body: wrong type, stale version (422), future acceptedAt (400), extra fields', async () => {
    const p = await makePatient(0, { consent: false });
    expect((await give(p.auth, { type: 'marketing', version: '1', acceptedAt: new Date().toISOString() })).status).toBe(400);
    expect((await give(p.auth, { type: 'recording', version: '1', acceptedAt: 'yesterday' })).status).toBe(400);
    expect((await give(p.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString(), userId: 'x' })).status).toBe(400);

    const future = await give(p.auth, { type: 'recording', version: '1', acceptedAt: new Date(Date.now() + 3600_000).toISOString() });
    expect(future.status).toBe(400);
    expect(future.body.meta.errorSources[0].path).toBe('acceptedAt');

    const stale = await give(p.auth, { type: 'recording', version: '0.9', acceptedAt: new Date().toISOString() });
    expect(stale.status).toBe(422);
    expect(stale.body.meta.errorSources[0].path).toBe('version');
    expect(await UserConsent.countDocuments({ userId: p.user._id })).toBe(0);
  });

  it('only patients and doctors; consent belongs to the token subject', async () => {
    const admin = await User.create({ name: 'A', email: `cons-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    const adminAuth = { Authorization: `Bearer ${(await issueTokenPair(admin)).accessToken}` };
    expect((await give(adminAuth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() })).status).toBe(403);
    expect((await request(app).get('/api/v1/users/me/consents')).status).toBe(401);

    const a = await makePatient(0, { consent: false });
    const b = await makePatient(0, { consent: false });
    await give(a.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() });
    expect((await mine(b.auth)).body.data.recording.isCurrent).toBe(false);
  });

  it('POST /calls answers 403 for a patient without current consent, before any cooldown or call', async () => {
    const doc = await makeDoctor();
    const p = await makePatient(100000, { consent: false });
    const res = await startCall(p.auth, doc.doctor._id);
    expect(res.status).toBe(403);
    expect(res.body.meta.code).toBe('consent_required');
    expect(res.body.meta.errorSources[0].path).toBe('recordingConsent');
    expect(await Call.countDocuments({ patientId: p.user._id })).toBe(0);

    await give(p.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() });
    // No cooldown was spent by the refused attempt.
    expect((await startCall(p.auth, doc.doctor._id)).status).toBe(201);
  });

  it('a new consent version (admin setting) requires accepting again', async () => {
    const doc = await makeDoctor();
    const p = await makePatient(100000); // accepted version 1
    await PlatformSetting.updateOne({}, { recordingConsentVersion: '2026-12' });
    expect((await startCall(p.auth, doc.doctor._id)).status).toBe(403);
    expect((await give(p.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() })).status).toBe(422);
    expect((await give(p.auth, { type: 'recording', version: '2026-12', acceptedAt: new Date().toISOString() })).status).toBe(201);
    expect((await startCall(p.auth, doc.doctor._id)).status).toBe(201);

    const pub = await request(app).get('/api/v1/config/public');
    expect(pub.body.data.recordingConsent).toEqual({ version: '2026-12' });
  });

  it('the admin can publish a new version through PUT /admin/settings (audited)', async () => {
    const admin = await User.create({ name: 'A', email: `cons-admin2-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    const adminAuth = { Authorization: `Bearer ${(await issueTokenPair(admin)).accessToken}` };
    const res = await request(app).put('/api/v1/admin/settings').set(adminAuth).send({ recordingConsentVersion: '2' });
    expect(res.status).toBe(200);
    expect(res.body.data.recordingConsentVersion).toBe('2');
    const bad = await request(app).put('/api/v1/admin/settings').set(adminAuth).send({ recordingConsentVersion: 'two words' });
    expect(bad.status).toBe(400);
  });

  it('a doctor without current consent cannot go online (HTTP, socket connect, heartbeat revival)', async () => {
    const doc = await makeDoctor({ online: false, consent: false });
    await withPayout(doc.doctor._id);
    const res = await goOnline(doc.auth);
    expect(res.status).toBe(403);
    expect(res.body.meta.code).toBe('consent_required');
    expect(res.body.meta.errorSources[0].path).toBe('recordingConsent');
    expect(await presenceService.goOnline(String(doc.user._id))).toBeNull();
    expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);

    await give(doc.auth, { type: 'recording', version: '1', acceptedAt: new Date().toISOString() });
    expect((await goOnline(doc.auth)).status).toBe(200);
    expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(true);

    // A new version is published while the presence key lapses: the heartbeat cannot revive it.
    await PlatformSetting.updateOne({}, { recordingConsentVersion: '3' });
    d.redis.advance(600);
    expect(await presenceService.renew(String(doc.doctor._id))).toEqual({ revived: false });
    expect(await presenceService.isOnline(String(doc.doctor._id))).toBe(false);
  });

  it('UserConsent is append-only', async () => {
    const p = await makePatient(0);
    await expect(UserConsent.updateOne({ userId: p.user._id }, { version: 'x' })).rejects.toThrow('append-only');
    await expect(UserConsent.deleteMany({ userId: p.user._id })).rejects.toThrow('append-only');
  });
});
