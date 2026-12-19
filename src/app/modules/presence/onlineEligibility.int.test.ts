// One rule for being online, whatever the way in: PUT /doctor/availability, the socket connect,
// and the heartbeat that revives an expired presence key (doctor.gate.ts checkOnlineEligibility).
import { EventEmitter } from 'events';
import request from 'supertest';
import app from '../../../app';
import { useTestDb } from '../../../test/helpers/db';
import { Doubles, installDoubles, makeDoctor, removeDoubles } from '../../../test/helpers/callFixtures';
import { Doctor } from '../doctor/doctor.model';
import { User } from '../user/user.model';
import { PlatformSetting } from '../platformSetting/platformSetting.model';
import { presenceService } from './presence.service';
import { registerPresenceHandlers } from './presence.socket';
import { logger } from '../../../shared/logger';

type Fixture = Awaited<ReturnType<typeof makeDoctor>>;

// Each blocker, applied to an otherwise eligible doctor, with the HTTP answer it must give.
const BLOCKERS: Array<{ name: string; status: number; code: string; apply: (d: Fixture) => Promise<unknown> }> = [
  { name: 'suspended', status: 403, code: 'suspended', apply: (d) => Doctor.updateOne({ _id: d.doctor._id }, { $set: { approvalStatus: 'suspended' } }) },
  { name: 'phone not verified', status: 403, code: 'phone_not_verified', apply: (d) => User.updateOne({ _id: d.user._id }, { $set: { phoneVerified: false } }) },
  { name: 'pending approval (rates set by an admin)', status: 403, code: 'not_approved', apply: (d) => Doctor.updateOne({ _id: d.doctor._id }, { $set: { approvalStatus: 'pending' } }) },
  { name: 'rejected', status: 403, code: 'not_approved', apply: (d) => Doctor.updateOne({ _id: d.doctor._id }, { $set: { approvalStatus: 'rejected' } }) },
  { name: 'recording consent not current', status: 403, code: 'recording_consent', apply: () => PlatformSetting.updateOne({}, { $set: { recordingConsentVersion: '99' } }, { upsert: true }) },
  { name: 'rates not approved', status: 422, code: 'rates_not_approved', apply: (d) => Doctor.updateOne({ _id: d.doctor._id }, { $set: { consultationRateNightPaise: null } }) },
];

describe('online eligibility: availability, socket connect and heartbeat apply the same checks', () => {
  useTestDb();
  let d: Doubles;
  beforeEach(() => {
    d = installDoubles();
  });
  afterAll(removeDoubles);

  const settle = () => new Promise((r) => setTimeout(r, 120));
  const connect = (f: Fixture) => {
    const sock = new EventEmitter() as EventEmitter & { user: { _id: string; role: string } };
    sock.user = { _id: String(f.user._id), role: 'doctor' };
    registerPresenceHandlers({ in: () => ({ fetchSockets: async () => [sock] }) } as never, sock as never);
    return sock;
  };
  const online = (f: Fixture) => presenceService.isOnline(String(f.doctor._id));
  const availability = (f: Fixture) => request(app).put('/api/v1/doctor/availability').set(f.auth).send({ isOnline: true });

  it('an eligible doctor goes online by every way in', async () => {
    const a = await makeDoctor({ online: false });
    expect((await availability(a)).status).toBe(200);
    expect(await online(a)).toBe(true);
    const b = await makeDoctor({ online: false });
    connect(b);
    await settle();
    expect(await online(b)).toBe(true);
    expect((await Doctor.findById(b.doctor._id).lean())!.isOnline).toBe(true);
  });

  for (const blocker of BLOCKERS) {
    it(`${blocker.name}: HTTP ${blocker.status}, socket connect refused, heartbeat does not revive`, async () => {
      // HTTP
      const h = await makeDoctor({ online: false });
      await blocker.apply(h);
      const res = await availability(h);
      expect(res.status).toBe(blocker.status);
      expect(await online(h)).toBe(false);
      if (blocker.code === 'recording_consent') {
        expect(res.body.meta?.errorSources?.[0]?.path ?? res.body.errorSources?.[0]?.path).toBe('recordingConsent');
        await PlatformSetting.updateOne({}, { $set: { recordingConsentVersion: '1' } });
      }

      // Socket connect, then a heartbeat while still blocked: never online.
      const c = await makeDoctor({ online: false });
      await blocker.apply(c);
      const info = jest.spyOn(logger, 'info');
      const sock = connect(c);
      await settle();
      expect(await online(c)).toBe(false);
      expect((await Doctor.findById(c.doctor._id).lean())!.isOnline).toBe(false);
      sock.emit('presence');
      await settle();
      expect(await online(c)).toBe(false);
      expect(info.mock.calls.some((call) => call[1] === 'doctor not put online' && (call[0] as { reason: string }).reason === blocker.code)).toBe(true);
      info.mockRestore();
      if (blocker.code === 'recording_consent') await PlatformSetting.updateOne({}, { $set: { recordingConsentVersion: '1' } });

      // Online while eligible; becomes blocked; the key expires; the heartbeat must not revive it.
      const r = await makeDoctor({ online: false });
      const rs = connect(r);
      await settle();
      expect(await online(r)).toBe(true);
      await blocker.apply(r);
      d.redis.advance(100); // past the 90 s presence TTL
      expect(await online(r)).toBe(false);
      rs.emit('presence');
      await settle();
      expect(await online(r)).toBe(false);
      if (blocker.code === 'recording_consent') await PlatformSetting.updateOne({}, { $set: { recordingConsentVersion: '1' } });
    });
  }

  it('a doctor refused at connect comes online on the next heartbeat once eligible (rates approved)', async () => {
    const f = await makeDoctor({ online: false, day: null, night: null });
    const sock = connect(f);
    await settle();
    expect(await online(f)).toBe(false);
    await Doctor.updateOne({ _id: f.doctor._id }, { $set: { consultationRateDayPaise: 1500, consultationRateNightPaise: 2500 } });
    sock.emit('presence');
    await settle();
    expect(await online(f)).toBe(true);
  });

  it('a blocked account is never put online by the socket (the HTTP route refuses it at authentication)', async () => {
    const f = await makeDoctor({ online: false });
    await User.updateOne({ _id: f.user._id }, { $set: { status: 'blocked' } });
    expect((await availability(f)).status).toBe(403);
    connect(f);
    await settle();
    expect(await online(f)).toBe(false);
  });
});
