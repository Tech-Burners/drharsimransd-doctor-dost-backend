// npm run migrate:call-prescription-status — the same idempotent backfill the API runs at startup.
import { connectMongo } from '../shared/db';
import { backfillCallPrescriptionStatus } from '../app/DB/backfillCallPrescriptionStatus';

connectMongo()
  .then(() => backfillCallPrescriptionStatus())
  .then((n) => {
    // eslint-disable-next-line no-console
    console.log(`calls set to prescriptionStatus not_required: ${n}`);
    process.exit(0);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
