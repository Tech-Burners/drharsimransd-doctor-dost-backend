/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// Development helper: clear the Redis abuse counters and OTP cooldowns that get in the way of
// testing.
//   npm run dev:reset-limits                      every rate-limit and cooldown key
//   npm run dev:reset-limits -- doctor@example.com  only that account's keys
//   npm run dev:reset-limits -- +919876543210       only that phone's keys (and its accounts')
// The limits themselves are not changed: the next request starts counting again from zero.
// Only the key families of shared/rateLimit.ts are touched (SCAN + DEL, never FLUSHDB):
// doctor presence and the BullMQ queues are left alone. Refuses to run when NODE_ENV=production.
import mongoose from 'mongoose';
import type { Redis } from 'ioredis';
import config from '../app/config';
import { connectMongo } from '../shared/db';
import { createRedisConnection } from '../shared/redis';
import { User } from '../app/modules/user/user.model';
import { PHONE_REGEX } from '../app/modules/auth/auth.constants';
import { assertNotProduction } from './devGuard';

const SCRIPT = 'dev:reset-limits';
assertNotProduction(SCRIPT);

/** Every key family the app counts in Redis through shared/rateLimit.ts. */
const ALL_PATTERNS = [
  'rl:global:*', // global API limit, per user / per IP
  'login:*', // login per IP, failures and lock per email
  'register:*',
  'forgot:*',
  'check:*', // reset-password / verify-email code checks
  'social:*',
  'phoneotp:*', // doctor phone OTP send / verify
  'otp:cooldown:*', // 60 s resend cooldown per receiver
  'call:cooldown:*', // patient call attempt cooldown
  'call-photo:*',
  'contact:*',
  'wallet:order:*',
];

/** Keys that count per IP: not tied to one account, so a targeted reset leaves them. */
const IP_PATTERNS = ['rl:global:ip:*', 'login:ip:*', 'register:ip:*', 'forgot:ip:*', 'check:ip:*', 'social:ip:*', 'phoneotp:send:ip:*', 'contact:ip:*', 'wallet:order:ip:*'];

/** Redis glob metacharacters in an email or phone must match literally. */
const glob = (s: string) => s.replace(/[*?[\]\\]/g, '\\$&');

const scan = async (redis: Redis, pattern: string): Promise<string[]> => {
  const found: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    found.push(...keys);
  } while (cursor !== '0');
  return found;
};

const patternsForEmail = (email: string) => {
  const e = glob(email);
  return [`login:fail:${e}`, `login:lock:${e}`, `register:email:${e}`, `forgot:email:${e}`, `check:email:${e}`, `otp:cooldown:*:${e}`];
};

const patternsForUser = (id: string) => [
  `rl:global:user:${id}`,
  `phoneotp:*:user:${id}`,
  `call:cooldown:patient:${id}`,
  `call-photo:upload:${id}`,
  `contact:user:${id}`,
  `wallet:order:user:${id}`,
];

const patternsForPhone = (phone: string) => [`otp:cooldown:*:${glob(phone)}`];

/** The patterns for one email or phone, plus every account that carries it. */
const targetedPatterns = async (target: string): Promise<{ patterns: string[]; accounts: string[] }> => {
  const isEmail = target.includes('@');
  const value = isEmail ? target.toLowerCase() : target;
  if (!isEmail && !PHONE_REGEX.test(value)) {
    throw new Error(`"${target}" is neither an email nor an E.164 phone (e.g. +919876543210)`);
  }
  await connectMongo();
  const users = await User.find(isEmail ? { email: value } : { phone: value })
    .select('_id email phone role')
    .lean();

  const patterns = new Set(isEmail ? patternsForEmail(value) : patternsForPhone(value));
  for (const u of users) {
    patternsForUser(String(u._id)).forEach((p) => patterns.add(p));
    if (u.email) patternsForEmail(String(u.email).toLowerCase()).forEach((p) => patterns.add(p));
    if (u.phone) patternsForPhone(String(u.phone)).forEach((p) => patterns.add(p));
  }
  return { patterns: [...patterns], accounts: users.map((u) => `${u.email} (${u.role})`) };
};

const main = async () => {
  if (!config.redis_url) throw new Error('REDIS_URL is not set');
  const target = process.argv.slice(2)[0]?.trim();

  const { patterns, accounts } = target ? await targetedPatterns(target) : { patterns: ALL_PATTERNS, accounts: [] };
  if (target) {
    console.log(accounts.length ? `Accounts: ${accounts.join(', ')}` : `No account found for ${target}; clearing its keys only.`);
  }

  const redis = createRedisConnection();
  try {
    const keys = new Set<string>();
    for (const p of patterns) (await scan(redis, p)).forEach((k) => keys.add(k));
    const list = [...keys].sort();
    for (let i = 0; i < list.length; i += 500) await redis.del(...list.slice(i, i + 500));

    console.log(list.length ? `Cleared ${list.length} key(s):` : 'Nothing to clear.');
    list.forEach((k) => console.log(`  ${k}`));

    if (target) {
      const ipKeys = new Set<string>();
      for (const p of IP_PATTERNS) (await scan(redis, p)).forEach((k) => ipKeys.add(k));
      if (ipKeys.size) {
        console.log(`${ipKeys.size} per-IP counter(s) left (not tied to one account). Run without an argument to clear everything.`);
      }
    }
    console.log('An OTP locked by wrong guesses ("Too many incorrect attempts") is reset by sending a new code.');
  } finally {
    redis.disconnect();
  }
};

main()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error(`${SCRIPT}: ${err instanceof Error ? err.message : String(err)}`);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  });
