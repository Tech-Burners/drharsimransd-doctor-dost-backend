const dns = require("dns");
dns.setServers(['8.8.8.8', '8.8.4.4']);


import {  createServer, Server } from 'http';
import app from './app';
import colors from 'colors'; // Ensure correct import
import config from './app/config';
import createDefaultAdmin from './app/DB/createDefaultAdmin';
import { migrateUserPhoneIndex } from './app/DB/migrateUserPhoneIndex';
import { WithdrawalRequest } from './app/modules/withdrawalRequest/withdrawalRequest.model';
import { RetainerPeriod } from './app/modules/doctor/retainerPeriod.model';
import { backfillCallPrescriptionStatus } from './app/DB/backfillCallPrescriptionStatus';
import { initSocketIO } from './socket';
import { checkCallingReadiness } from './app/modules/call/callReadiness';
import { logger } from './shared/logger';
import { startWorkerHeartbeatMonitor, WORKER_STARTUP_GRACE_MS } from './shared/workerHeartbeat';
import { connectMongo } from './shared/db';
import { captureException, flushSentry, initSentry } from './shared/sentry';
// import { startSubscriptionCronJobs } from './app/modules/payment/payment.cron';
import 'dotenv/config';

initSentry('api');

// Create a new HTTP server
const socketServer = createServer();


let server: Server;

async function main() {
  try {

    const dbStartTime = Date.now();
    const loadingFrames = ["🌍", "🌎", "🌏"]; // Loader animation frames
    let frameIndex = 0;

    // Start the connecting animation
    const loader = setInterval(() => {
      process.stdout.write(
        `\rMongoDB connecting ${loadingFrames[frameIndex]} Please wait 😢`,
      );
      frameIndex = (frameIndex + 1) % loadingFrames.length;
    }, 300); // Update frame every 300ms


    // console.log('config.database_url', config.database_url);


    // Connect to MongoDB with a timeout
    // maxPoolSize comes from MONGO_MAX_POOL_SIZE (see shared/db.ts).
    await connectMongo();


    // Stop the connecting animation
    clearInterval(loader);
    logger.info(
      `\r✅ Mongodb connected successfully in ${Date.now() - dbStartTime}ms`,
    );

    // ✅ START CRON JOBS HERE
    // startSubscriptionCronJobs();

    //create a defult admin
    createDefaultAdmin()

    // Idempotent: the doctor phone index now covers verified phones only.
    await migrateUserPhoneIndex().catch((err) => logger.error({ err }, 'phone index migration failed'));
    // Idempotent: the partial unique (doctorId, idempotencyKey) index on withdrawal requests.
    // autoIndex also builds it, but swallows a failure; this one is logged.
    await WithdrawalRequest.createIndexes().catch((err) => logger.error({ err }, 'withdrawal request indexes failed'));
    // Idempotent: the same partial unique index on retainer periods.
    await RetainerPeriod.createIndexes().catch((err) => logger.error({ err }, 'retainer period indexes failed'));
    // Idempotent: never-connected calls no longer read as "prescription pending" (dashboard gap 14).
    await backfillCallPrescriptionStatus()
      .then((n) => n && logger.info({ calls: n }, 'calls set to prescriptionStatus not_required'))
      .catch((err) => logger.error({ err }, 'call prescription status backfill failed'));

    // Names only, never values: whether POST /calls can work on this instance.
    await checkCallingReadiness()
      .then((r) =>
        r.configured
          ? logger.info({ warnings: r.warnings }, `calling configured${r.warnings.length ? ' (with warnings)' : ''}`)
          : logger.warn({ missing: r.missing, warnings: r.warnings }, 'calling NOT configured: POST /calls will answer 503'),
      )
      .catch((err) => logger.error({ err }, 'calling readiness check failed'));


    // Read-only watch on the worker heartbeat: a warning after the startup grace if the worker is
    // not running, then once per outage. The API never runs the sweep itself.
    startWorkerHeartbeatMonitor();
    logger.info({ graceSeconds: WORKER_STARTUP_GRACE_MS / 1000 }, 'worker heartbeat check armed');

    // Start HTTP server
    server = createServer(app);

    server.listen(Number(config.port), () => {
      console.log(
        colors.green(`---> DoctorDost server is listening on  : http://${config.ip}:${config.port}`).bold,
      );
    // Initialize Socket.IO
    initSocketIO(socketServer);

    });
  } catch (err) {
    console.error('Error starting the server:', err);
    console.log(err);
  }
}

main();

// Graceful shutdown for unhandled rejections
process.on('unhandledRejection', async (err) => {
  logger.error({ err }, 'Unhandled rejection detected');
  captureException(err);
  await flushSentry();
  if (server) {
    server.close(() => {
      process.exit(1);
    });
  }
  process.exit(1); // Ensure process exits
});

// Graceful shutdown for uncaught exceptions
process.on('uncaughtException', (err) => {
  logger.error({ err }, 'Uncaught exception detected');
  captureException(err);
  if (server) {
    server.close(() => {
      process.exit(1);
    });
  }
});
