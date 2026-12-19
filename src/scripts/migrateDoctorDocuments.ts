/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// npm run migrate:doctor-documents [-- --dry-run]
// Moves doctor certificates and signatures out of public/uploads into private storage
// (src/app/DB/migrateDoctorDocuments.ts). Idempotent; safe to run again. Run it once on every
// environment that has uploads from before private storage, production included.
import mongoose from 'mongoose';
import { connectMongo } from '../shared/db';
import { migrateDoctorDocuments } from '../app/DB/migrateDoctorDocuments';

const dryRun = process.argv.slice(2).includes('--dry-run');

connectMongo()
  .then(() => migrateDoctorDocuments({ dryRun }))
  .then(async (r) => {
    console.log(`${dryRun ? 'Dry run: would move' : 'Moved'} ${r.moved.length} document(s) to private storage.`);
    r.moved.forEach((m) => console.log(`  ${m.path} -> ${m.key} (${m.records} record(s))`));
    if (r.missing.length) {
      console.log(`${r.missing.length} recorded path(s) have no file on disk (left as they are, still refused):`);
      r.missing.forEach((p) => console.log(`  ${p}`));
    }
    await mongoose.disconnect();
  })
  .catch(async (err) => {
    console.error(`migrate:doctor-documents: ${err instanceof Error ? err.message : String(err)}`);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  });
