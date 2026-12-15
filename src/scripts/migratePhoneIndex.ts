// npm run migrate:phone-index — the same idempotent migration the API runs at startup.
import { connectMongo } from '../shared/db';
import { migrateUserPhoneIndex } from '../app/DB/migrateUserPhoneIndex';

connectMongo()
  .then(() => migrateUserPhoneIndex())
  .then((r) => {
    // eslint-disable-next-line no-console
    console.log(`users phone index: ${r}`);
    process.exit(0);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
