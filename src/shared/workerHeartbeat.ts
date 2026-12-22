// Worker liveness. The worker process writes a Redis key every 15 s with a 60 s TTL; the API only
// READS it: /health reports worker up|down, and the API logs a warning when it goes missing.
// The API never runs the sweep or any job itself (it would then run once per API instance), so
// while the worker is down, overdue calls simply wait: the worker's 30 s sweep finalizes them
// once it is back (call.sweep.ts, idempotent).
import { getRedis } from './redis';
import { logger } from './logger';

export const WORKER_HEARTBEAT_KEY = 'worker:heartbeat';
export const WORKER_HEARTBEAT_EVERY_MS = 15_000;
export const WORKER_HEARTBEAT_TTL_SECONDS = 60;
/** API and worker start together: give the worker this long to write its first beat. */
export const WORKER_STARTUP_GRACE_MS = 60_000;
const MONITOR_EVERY_MS = 30_000;

/** The two Redis commands used here, so tests can pass a fake. */
export interface HeartbeatStore {
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

const defaultStore = (): HeartbeatStore => getRedis() as unknown as HeartbeatStore;

export const writeWorkerHeartbeat = async (store: HeartbeatStore = defaultStore(), now = new Date()) => {
  await store.set(WORKER_HEARTBEAT_KEY, now.toISOString(), 'EX', WORKER_HEARTBEAT_TTL_SECONDS);
};

/** True while the key exists. Any Redis error counts as "not alive". */
export const isWorkerAlive = async (store?: HeartbeatStore): Promise<boolean> => {
  try {
    return (await (store ?? defaultStore()).get(WORKER_HEARTBEAT_KEY)) !== null;
  } catch {
    return false;
  }
};

/** Worker process only. Beats now, then every 15 s. A failed beat is logged, never fatal. */
export const startWorkerHeartbeat = (store: HeartbeatStore = defaultStore()): (() => void) => {
  const beat = () =>
    writeWorkerHeartbeat(store).catch((err) => logger.error({ err }, 'worker heartbeat write failed'));
  void beat();
  const timer = setInterval(beat, WORKER_HEARTBEAT_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
};

/**
 * API process only: warns when the worker heartbeat is missing. The first check runs after the
 * startup grace; after that it warns ONCE per outage (and logs when the worker is back), so a
 * long outage does not flood the log. Returns the check so tests can drive it.
 */
export const createWorkerHeartbeatMonitor = (alive: () => Promise<boolean> = () => isWorkerAlive()) => {
  let down = false;
  return async (): Promise<'up' | 'down'> => {
    const up = await alive();
    if (!up && !down) {
      down = true;
      logger.warn(
        { key: WORKER_HEARTBEAT_KEY },
        'worker heartbeat MISSING: the worker process is not running. Calls will not be finalized or billed, prescription reminders/expiry and sweeps will not run until it is back. Start it with `npm run worker` (or the worker service).',
      );
    } else if (up && down) {
      down = false;
      logger.info('worker heartbeat is back');
    }
    return up ? 'up' : 'down';
  };
};

export const startWorkerHeartbeatMonitor = (graceMs = WORKER_STARTUP_GRACE_MS): (() => void) => {
  const check = createWorkerHeartbeatMonitor();
  const run = () => void check().catch(() => undefined);
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    run();
    interval = setInterval(run, MONITOR_EVERY_MS);
    interval.unref();
  }, graceMs);
  first.unref();
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
};
