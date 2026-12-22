// UNIT tests of the worker heartbeat: the key, its TTL, and the API-side missing-worker warning.
import { FakeRedis } from '../test/helpers/fakeRedis';
import { logger } from './logger';
import {
  createWorkerHeartbeatMonitor, HeartbeatStore, isWorkerAlive, WORKER_HEARTBEAT_KEY, writeWorkerHeartbeat,
} from './workerHeartbeat';

describe('worker heartbeat', () => {
  it('a beat makes the worker alive for 60 s; with no further beat it is down', async () => {
    const r = new FakeRedis();
    const store = r as unknown as HeartbeatStore;
    expect(await isWorkerAlive(store)).toBe(false);
    await writeWorkerHeartbeat(store);
    expect(await r.get(WORKER_HEARTBEAT_KEY)).not.toBeNull();
    r.advance(45);
    expect(await isWorkerAlive(store)).toBe(true);
    await writeWorkerHeartbeat(store); // the next 15 s beat renews it
    r.advance(45);
    expect(await isWorkerAlive(store)).toBe(true);
    r.advance(16);
    expect(await isWorkerAlive(store)).toBe(false);
  });

  it('a Redis error counts as down, never throws', async () => {
    const r = new FakeRedis();
    r.down = true;
    expect(await isWorkerAlive(r as unknown as HeartbeatStore)).toBe(false);
  });

  it('the API monitor warns ONCE per outage and notes the recovery', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
    let up = false;
    const check = createWorkerHeartbeatMonitor(async () => up);
    try {
      expect(await check()).toBe('down');
      await check();
      await check();
      const missing = () => warn.mock.calls.filter((c) => String(c[1]).includes('worker heartbeat MISSING')).length;
      expect(missing()).toBe(1);
      up = true;
      expect(await check()).toBe('up');
      expect(info.mock.calls.filter((c) => c[0] === 'worker heartbeat is back')).toHaveLength(1);
      await check();
      up = false;
      await check();
      expect(missing()).toBe(2); // a second outage warns again
    } finally {
      warn.mockRestore();
      info.mockRestore();
    }
  });
});
