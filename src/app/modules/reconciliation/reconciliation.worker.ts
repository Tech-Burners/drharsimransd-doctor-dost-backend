// Nightly reconciliation registration — WORKER process only (src/worker.ts).
// Task 9.11 extends this same job with alerting; do not add a second scheduler.
import { Worker } from 'bullmq';
import { createQueue, createWorker } from '../../../shared/queue';
import { logger } from '../../../shared/logger';
import {
  RECONCILIATION_CRON_PATTERN,
  RECONCILIATION_QUEUE,
  RECONCILIATION_SCHEDULER_ID,
  RECONCILIATION_TZ,
} from './reconciliation.constants';
import { reconciliationService } from './reconciliation.service';
import { alertService } from './alert.service';
import { razorpayReconService } from './razorpayRecon.service';

export const startReconciliationWorkers = async (): Promise<Worker[]> => {
  const queue = createQueue(RECONCILIATION_QUEUE);
  await queue.upsertJobScheduler(
    RECONCILIATION_SCHEDULER_ID,
    { pattern: RECONCILIATION_CRON_PATTERN, tz: RECONCILIATION_TZ },
    { name: 'nightly', data: {} },
  );

  const worker = createWorker(
    RECONCILIATION_QUEUE,
    async () => {
      const stats = await reconciliationService.runNightlyReconciliation();
      logger.info(stats, 'nightly reconciliation completed');
      // Task 9.12: Razorpay payments + settlements for the previous IST day (and missed days), before
      // the alert run so its findings go in tonight's digest. A failure here never blocks the alerts.
      try {
        const rzp = await razorpayReconService.run();
        logger.info(rzp, 'razorpay reconciliation completed');
      } catch (err) {
        logger.error({ err }, 'razorpay reconciliation failed');
      }
      // Task 9.11: email + in-app digest of the unalerted critical / warning findings. Never throws.
      const alerts = await alertService.runAlerts();
      logger.info(alerts, 'alert run completed');
    },
    1,
  );
  worker.on('closed', () => void queue.close());
  return [worker];
};
