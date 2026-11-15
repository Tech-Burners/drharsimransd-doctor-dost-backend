// Worker-process registrations for prescriptions (src/worker.ts calls this). Never imported by the API.
//   prescription-reminder   delayed job, 1 h after the call ended   -> remind the doctor if still pending
//   prescription-expiry     delayed job, 2 h after the call ended   -> refund + forfeit + expired
//   prescription-sweep      every 15 min                            -> expire what a lost job missed
// The producers are in call.jobs.ts (job id = call id, so enqueuing twice is a no-op). Every handler
// re-reads state and exits if it has already moved.
import { Worker } from 'bullmq';
import { createQueue, createWorker } from '../../../shared/queue';
import { logger } from '../../../shared/logger';
import { setCallId } from '../../../shared/requestContext';
import { CALL_QUEUES } from '../call/call.jobs';
import { prescriptionService } from './prescription.service';

export const PRESCRIPTION_SWEEP_QUEUE = 'prescription-sweep';
const SWEEP_EVERY_MS = 15 * 60 * 1000;

export const startPrescriptionWorkers = async (): Promise<Worker[]> => {
  const sweepQueue = createQueue(PRESCRIPTION_SWEEP_QUEUE);
  await sweepQueue.upsertJobScheduler('prescription-sweep', { every: SWEEP_EVERY_MS }, { name: 'sweep', data: {} });

  const sweep = createWorker(
    PRESCRIPTION_SWEEP_QUEUE,
    async () => {
      const stats = await prescriptionService.sweep();
      if (stats.expired || stats.alreadyRefunded || stats.skipped || stats.errors) logger.info(stats, 'prescription sweep');
    },
    1,
  );
  sweep.on('closed', () => void sweepQueue.close());

  const reminder = createWorker(CALL_QUEUES.PRESCRIPTION_REMINDER, async (job) => {
    setCallId(job.data.callId);
    await prescriptionService.sendReminder(job.data.callId);
  });
  const expiry = createWorker(CALL_QUEUES.PRESCRIPTION_EXPIRY, async (job) => {
    setCallId(job.data.callId);
    await prescriptionService.expire(job.data.callId);
  });

  return [sweep, reminder, expiry];
};
