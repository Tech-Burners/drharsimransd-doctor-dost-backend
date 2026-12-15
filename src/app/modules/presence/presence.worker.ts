// Worker-process registration for the presence cache sweep (src/worker.ts calls this).
// Never imported by the API: a schedule in the API process would run once per instance.
import { Worker } from 'bullmq';
import config from '../../config';
import { createQueue, createWorker } from '../../../shared/queue';
import { logger } from '../../../shared/logger';
import { runPresenceSweep } from './presence.service';

export const PRESENCE_SWEEP_QUEUE = 'presence-sweep';

export const startPresenceWorkers = async (): Promise<Worker[]> => {
  const everyMs = Math.max(1, config.presence_sweep_seconds) * 1000;
  const sweepQueue = createQueue(PRESENCE_SWEEP_QUEUE);
  await sweepQueue.upsertJobScheduler(
    'presence-sweep',
    { every: everyMs },
    { name: 'sweep', data: {} },
  );

  const sweep = createWorker(
    PRESENCE_SWEEP_QUEUE,
    async () => {
      const stats = await runPresenceSweep();
      if (stats.cleared || stats.errors || stats.sessions?.closed || stats.sessions?.errors) {
        logger.info(stats, 'presence sweep');
      }
    },
    1,
  );
  sweep.on('closed', () => void sweepQueue.close());

  return [sweep];
};
