import { isMongoReachable } from '../../../shared/db';
import { isRedisReachable } from '../../../shared/redis';
import { isWorkerAlive } from '../../../shared/workerHeartbeat';

export interface HealthChecks {
  mongo: () => Promise<boolean>;
  redis: () => Promise<boolean>;
  /** The worker heartbeat key exists. Reported only: never part of `status`. */
  worker?: () => Promise<boolean>;
}

export interface HealthReport {
  status: 'ok' | 'degraded';
  mongo: 'up' | 'down';
  redis: 'up' | 'down';
  worker: 'up' | 'down';
  uptimeSeconds: number;
}

const withTimeout = (p: Promise<boolean>, ms: number): Promise<boolean> =>
  Promise.race([p, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

const defaultChecks: HealthChecks = {
  mongo: isMongoReachable,
  redis: isRedisReachable,
  worker: () => isWorkerAlive(),
};

/**
 * Reports mongo and redis reachability, plus whether the worker heartbeat is present. A dependency
 * that hangs counts as down. `status` (and so the HTTP code) follows mongo and redis ONLY: a down
 * worker must not fail the API's health check, or the host would restart a healthy API.
 */
export const getHealth = async (
  checks: HealthChecks = defaultChecks,
  timeoutMs = 2000,
): Promise<HealthReport> => {
  const [mongo, redis, worker] = await Promise.all([
    withTimeout(checks.mongo().catch(() => false), timeoutMs),
    withTimeout(checks.redis().catch(() => false), timeoutMs),
    withTimeout((checks.worker ?? (async () => false))().catch(() => false), timeoutMs),
  ]);
  return {
    status: mongo && redis ? 'ok' : 'degraded',
    mongo: mongo ? 'up' : 'down',
    redis: redis ? 'up' : 'down',
    worker: worker ? 'up' : 'down',
    uptimeSeconds: Math.round(process.uptime()),
  };
};
