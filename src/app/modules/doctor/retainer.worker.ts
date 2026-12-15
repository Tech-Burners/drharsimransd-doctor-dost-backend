// Retainer threshold + inactivity checks — WORKER process only (src/worker.ts). Never imported by the API:
// a schedule registered in the API would run once per API instance.
import { Worker } from 'bullmq';
import config from '../../config';
import { createQueue, createWorker } from '../../../shared/queue';
import { logger } from '../../../shared/logger';
import { retainerService } from './retainer.service';

export const RETAINER_THRESHOLD_QUEUE = 'retainer-threshold';

export const startRetainerWorkers = async (): Promise<Worker[]> => {
  const everyMs = Math.max(60, config.retainer_threshold_check_seconds) * 1000;
  const queue = createQueue(RETAINER_THRESHOLD_QUEUE);
  await queue.upsertJobScheduler('retainer-threshold', { every: everyMs }, { name: 'check', data: {} });

  const worker = createWorker(
    RETAINER_THRESHOLD_QUEUE,
    async () => {
      const threshold = await retainerService.runThresholdCheck();
      if (threshold.notified || threshold.errors) logger.info(threshold, 'retainer threshold check');
      // Same tick: retainer doctors offline for PlatformSetting.retainerInactivityAlertDays.
      const inactivity = await retainerService.runInactivityCheck();
      if (inactivity.notified || inactivity.errors) logger.info(inactivity, 'retainer inactivity check');
    },
    1,
  );
  worker.on('closed', () => void queue.close());
  return [worker];
};
