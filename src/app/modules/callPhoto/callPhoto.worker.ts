// Media retention — WORKER process only (src/worker.ts). Hourly: unattached call photo uploads
// older than 24h, and call photos older than PlatformSetting.photoRetentionYears. Call
// recordings join this job when recording storage is built (same bucket, same policy shape).
import { Worker } from 'bullmq';
import { createQueue, createWorker } from '../../../shared/queue';
import { logger } from '../../../shared/logger';
import { callPhotoService } from './callPhoto.service';

export const MEDIA_RETENTION_QUEUE = 'media-retention';
const EVERY_MS = 60 * 60 * 1000;

export const startMediaRetentionWorkers = async (): Promise<Worker[]> => {
  const queue = createQueue(MEDIA_RETENTION_QUEUE);
  await queue.upsertJobScheduler('media-retention', { every: EVERY_MS }, { name: 'cleanup', data: {} });
  const worker = createWorker(
    MEDIA_RETENTION_QUEUE,
    async () => {
      const stats = await callPhotoService.runCleanup();
      if (stats.unattachedDeleted || stats.expiredDeleted || stats.errors) logger.info(stats, 'call photo cleanup');
    },
    1,
  );
  worker.on('closed', () => void queue.close());
  return [worker];
};
