/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// Shared guard for the dev:* helper scripts. They write straight to the database with an admin's
// authority, so they refuse to run in production, whatever else is set.
import 'dotenv/config';
import mongoose from 'mongoose';
import config from '../app/config';
import { connectMongo } from '../shared/db';

export const assertNotProduction = (script: string): void => {
  if ((process.env.NODE_ENV || config.NODE_ENV) === 'production') {
    console.error(`${script}: refused, NODE_ENV is production. This is a development helper only.`);
    process.exit(1);
  }
};

/** Runs `main` against the configured database, then disconnects. Exit code 1 on any error. */
export const runDevScript = (script: string, main: () => Promise<void>): void => {
  assertNotProduction(script);
  connectMongo()
    .then(main)
    .then(() => mongoose.disconnect())
    .catch(async (err) => {
      console.error(`${script}: ${err instanceof Error ? err.message : String(err)}`);
      await mongoose.disconnect().catch(() => undefined);
      process.exit(1);
    });
};

/** The first positional argument after `npm run <script> --`. */
export const argOrExit = (script: string, usage: string, index = 0): string => {
  const value = process.argv.slice(2)[index];
  if (!value) {
    console.error(`Usage: ${usage}`);
    process.exit(1);
  }
  return value;
};
