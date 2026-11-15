// Presence cache sweep (Phase 8 Task 8.1). Uses the real replica-set Mongo + FakeRedis
// (same store presence uses via withStore). Does not start BullMQ; that registration lives
// only in the worker process.
import { useTestDb } from '../../../test/helpers/db';
import { FakeRedis } from '../../../test/helpers/fakeRedis';
import { setRateLimitStore } from '../../../shared/rateLimit';
import { Doctor } from '../doctor/doctor.model';
import { makeDoctor } from '../../../test/helpers/callFixtures';
import { presenceService, runPresenceSweep } from './presence.service';

describe('presence sweep (Phase 8)', () => {
  useTestDb();
  let redis: FakeRedis;

  beforeEach(() => {
    redis = new FakeRedis();
    setRateLimitStore(redis);
  });
  afterEach(() => {
    setRateLimitStore(null);
  });

  it('cached online with no Redis key -> isOnline false and lastOnlineAt stamped', async () => {
    const { doctor } = await makeDoctor({ online: false });
    const prior = new Date('2026-01-01T00:00:00.000Z');
    await Doctor.updateOne(
      { _id: doctor._id },
      { $set: { isOnline: true, lastOnlineAt: prior } },
    );
    expect(await presenceService.isOnline(String(doctor._id))).toBe(false);

    const before = Date.now();
    const stats = await runPresenceSweep();
    const after = Date.now();

    expect(stats).toMatchObject({ checked: 1, cleared: 1, errors: 0 });
    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row.isOnline).toBe(false);
    expect(row.lastOnlineAt).toBeInstanceOf(Date);
    expect(row.lastOnlineAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.lastOnlineAt!.getTime()).toBeLessThanOrEqual(after);
    expect(row.lastOnlineAt!.getTime()).not.toBe(prior.getTime());
  });

  it('live Redis presence key -> online cache left unchanged', async () => {
    const { doctor } = await makeDoctor({ online: false });
    const stamped = new Date('2026-02-15T12:00:00.000Z');
    await Doctor.updateOne(
      { _id: doctor._id },
      { $set: { isOnline: true, lastOnlineAt: stamped } },
    );
    await presenceService.heartbeat(String(doctor._id));
    expect(await presenceService.isOnline(String(doctor._id))).toBe(true);

    const stats = await runPresenceSweep();

    expect(stats).toMatchObject({ checked: 1, cleared: 0, errors: 0 });
    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row.isOnline).toBe(true);
    expect(row.lastOnlineAt!.getTime()).toBe(stamped.getTime());
  });

  it('already offline -> not queried and not updated', async () => {
    const { doctor } = await makeDoctor({ online: false });
    await Doctor.updateOne(
      { _id: doctor._id },
      { $set: { isOnline: false, lastOnlineAt: null } },
    );

    const spy = jest.spyOn(Doctor, 'updateOne');
    const stats = await runPresenceSweep();

    expect(stats).toMatchObject({ checked: 0, cleared: 0, errors: 0 });
    expect(spy).not.toHaveBeenCalled();
    const row = (await Doctor.findById(doctor._id).lean())!;
    expect(row.isOnline).toBe(false);
    expect(row.lastOnlineAt).toBeNull();
    spy.mockRestore();
  });
});
