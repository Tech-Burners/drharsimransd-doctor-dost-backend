// REAL Redis + real BullMQ + real MongoDB. Skipped unless TEST_REDIS_URL is set (docs/TESTING.md).
// Flushes that Redis database. Covers what the doubles cannot: the delayed jobs really firing, the real
// removal of both jobs on submit, and the 15 minute sweep scheduler running from BullMQ.
import IORedis from 'ioredis';
import mongoose from 'mongoose';
import { useTestDb } from '../../../test/helpers/db';
import config from '../../config';
import { closeRedis } from '../../../shared/redis';
import { createQueue } from '../../../shared/queue';
import { setRateLimitStore } from '../../../shared/rateLimit';
import { InMemoryStorage, setStorage } from '../../../shared/storage';
import { setCallJobs, closeCallQueues, CALL_QUEUES, tryJob } from '../call/call.jobs';
import { Doubles, installDoubles, makeDoctor, makePatient, makeSettings, NOON_IST, removeDoubles, talk } from '../../../test/helpers/callFixtures';
import { callService } from '../call/call.service';
import { Call } from '../call/call.model';
import { Doctor } from '../doctor/doctor.model';
import { DoctorEarning } from '../doctorEarning/doctorEarning.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { PRESCRIPTION_SWEEP_QUEUE, startPrescriptionWorkers } from './prescription.worker';

const url = process.env.TEST_REDIS_URL;
const d = url ? describe : describe.skip;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn: () => Promise<boolean>, ms = 25_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(400);
  }
  return false;
};

d('prescription jobs against real Redis and BullMQ', () => {
  useTestDb();
  let doubles: Doubles;
  const original = { redis: config.redis_url };

  beforeAll(async () => {
    const r = new IORedis(url as string);
    await r.flushdb();
    await r.quit();
    config.redis_url = url;
  });
  beforeEach(() => {
    doubles = installDoubles();
    setStorage(new InMemoryStorage());
    setRateLimitStore(null);
    setCallJobs(null); // real BullMQ producers
  });
  afterAll(async () => {
    config.redis_url = original.redis;
    removeDoubles();
    setStorage(null);
    await closeCallQueues();
    await closeRedis();
  });

  const finishedCall = async () => {
    await makeSettings();
    const patient = await makePatient(50000);
    const doc = await makeDoctor();
    await Doctor.updateOne({ _id: doc.doctor._id }, { registrationNumber: 'TMC/12345', qualification: 'MBBS', medicalCouncil: 'Tripura Medical Council' });
    const out = await callService.start({ userId: String(patient.user._id), role: 'patient' }, { doctorId: String(doc.doctor._id) }, { now: NOON_IST });
    await callService.accept({ userId: String(doc.user._id), role: 'doctor' }, out.callId);
    await talk((await Call.findById(out.callId).lean())!, 120);
    await callService.finalize(out.callId);
    return { patient, doc, callId: out.callId };
  };
  const setDeadline = (callId: string, at: Date) => Call.collection.updateOne({ _id: new mongoose.Types.ObjectId(callId) }, { $set: { prescriptionDeadlineAt: at } });

  it('finalize really queues both delayed jobs under the call id, and removePrescriptionJobs really removes both', async () => {
    const { callId } = await finishedCall();
    const reminder = createQueue(CALL_QUEUES.PRESCRIPTION_REMINDER);
    const expiry = createQueue(CALL_QUEUES.PRESCRIPTION_EXPIRY);
    try {
      expect(await reminder.getJob(callId)).toBeTruthy();
      expect(await expiry.getJob(callId)).toBeTruthy();
      // queueing again is a no-op (same job id)
      await tryJob('prescription', (j) => j.schedulePrescriptionJobs(callId, 3_600_000, 7_200_000));
      expect(await expiry.getJobCountByTypes('delayed')).toBe(1);

      expect(await tryJob('prescription', (j) => j.removePrescriptionJobs(callId))).toBe(true);
      expect(await reminder.getJob(callId)).toBeFalsy();
      expect(await expiry.getJob(callId)).toBeFalsy();
      expect(await tryJob('prescription', (j) => j.removePrescriptionJobs(callId))).toBe(true); // already gone: harmless
    } finally {
      await Promise.all([reminder.close(), expiry.close()]);
    }
  }, 60_000);

  it('worker: the delayed EXPIRY job fires, refunds the patient and forfeits the earning, exactly once', async () => {
    const { callId } = await finishedCall();
    await tryJob('prescription', (j) => j.removePrescriptionJobs(callId));
    await setDeadline(callId, new Date(Date.now() - 1000));
    const workers = await startPrescriptionWorkers();
    try {
      expect(await tryJob('prescription', (j) => j.schedulePrescriptionJobs(callId, 60_000, 1500))).toBe(true);
      const done = await waitFor(async () => (await Call.findById(callId).lean())?.prescriptionStatus === 'expired');
      expect(done).toBe(true);
      expect(await WalletLedger.countDocuments({ idempotencyKey: `call:${callId}:refund` })).toBe(1);
      expect((await DoctorEarning.findOne({ callId }).lean())!.status).toBe('forfeited');
      await sleep(1500); // nothing runs it a second time
      expect(await WalletLedger.countDocuments({ idempotencyKey: `call:${callId}:refund` })).toBe(1);
    } finally {
      await Promise.all(workers.map((w) => w.close()));
    }
  }, 60_000);

  it('worker: the delayed REMINDER job fires and pushes to the doctor while the prescription is still pending', async () => {
    const { callId } = await finishedCall();
    await tryJob('prescription', (j) => j.removePrescriptionJobs(callId));
    await setDeadline(callId, new Date(Date.now() + 3_600_000));
    const workers = await startPrescriptionWorkers();
    try {
      await tryJob('prescription', (j) => j.schedulePrescriptionJobs(callId, 1000, 3_600_000));
      const sent = await waitFor(async () => {
        const { OutboxEvent } = await import('../outbox/outbox.model');
        return (await OutboxEvent.countDocuments({ type: 'prescription.reminder' })) >= 1;
      });
      expect(sent).toBe(true);
      expect((await Call.findById(callId).lean())!.prescriptionStatus).toBe('pending'); // a reminder never moves money
      expect(await WalletLedger.countDocuments({ idempotencyKey: `call:${callId}:refund` })).toBe(0);
    } finally {
      await Promise.all(workers.map((w) => w.close()));
    }
    expect(doubles.agora).toBeTruthy();
  }, 60_000);

  it('worker: the 15 minute sweep scheduler (first run immediate) expires what a lost job missed', async () => {
    const { callId } = await finishedCall();
    await tryJob('prescription', (j) => j.removePrescriptionJobs(callId)); // as if Redis had lost them
    await setDeadline(callId, new Date(Date.now() - 60_000));
    // An earlier test already started this scheduler and spent its immediate first run; start from a clean queue.
    const sweepQueue = createQueue(PRESCRIPTION_SWEEP_QUEUE);
    await sweepQueue.obliterate({ force: true });
    await sweepQueue.close();
    const workers = await startPrescriptionWorkers();
    try {
      const done = await waitFor(async () => (await Call.findById(callId).lean())?.prescriptionStatus === 'expired');
      expect(done).toBe(true);
      expect(await WalletLedger.countDocuments({ idempotencyKey: `call:${callId}:refund` })).toBe(1);
    } finally {
      await Promise.all(workers.map((w) => w.close()));
    }
  }, 60_000);
});
