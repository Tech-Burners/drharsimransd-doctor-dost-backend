// The global API limit (middleware/globalRateLimit.ts) through the real app: shared store
// (FakeRedis standing in for Redis), per user when signed in, per IP otherwise, exemptions,
// trust proxy, fail-open. The limits are lowered here so the windows are cheap to exhaust.
import request from 'supertest';
import app from '../../app';
import config, { parseTrustProxy } from '../config';
import { useTestDb } from '../../test/helpers/db';
import { FakeRedis } from '../../test/helpers/fakeRedis';
import { setRateLimitStore } from '../../shared/rateLimit';
import { makePatient, makeSettings } from '../../test/helpers/callFixtures';

describe('Global rate limit', () => {
  useTestDb();
  let redis: FakeRedis;
  const original = { ...config.rate_limit };

  beforeEach(async () => {
    redis = new FakeRedis();
    setRateLimitStore(redis);
    Object.assign(config.rate_limit, { windowSeconds: 900, userMax: 3, ipMax: 5 });
    await makeSettings();
  });
  afterEach(() => {
    app.set('trust proxy', config.trust_proxy);
  });
  afterAll(() => {
    Object.assign(config.rate_limit, original);
    setRateLimitStore(null);
  });

  const pub = (headers: Record<string, string> = {}) => request(app).get('/api/v1/config/public').set(headers);
  const statuses = async (n: number, send: () => request.Test) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await send()).status);
    return out;
  };

  it('anonymous requests are limited per IP, with the standard headers and the error envelope', async () => {
    const first = await pub();
    expect(first.status).toBe(200);
    expect(first.headers['ratelimit-limit']).toBe('5');
    expect(first.headers['ratelimit-remaining']).toBe('4');
    expect(await statuses(4, () => pub())).toEqual([200, 200, 200, 200]);

    const blocked = await pub();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('900');
    expect(blocked.body).toMatchObject({ success: false, data: null, message: expect.stringContaining('Too many requests') });
  });

  it('the window ends and the subject may continue', async () => {
    await statuses(5, () => pub());
    expect((await pub()).status).toBe(429);
    redis.advance(901);
    expect((await pub()).status).toBe(200);
  });

  it('signed-in requests are limited per user: one user cannot use up another\'s or the IP\'s quota', async () => {
    const a = await makePatient(0);
    const b = await makePatient(0);
    expect(await statuses(3, () => pub(a.auth))).toEqual([200, 200, 200]);
    const blocked = await pub(a.auth);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['ratelimit-limit']).toBe('3');

    // Same machine, same IP: B and anonymous callers are unaffected.
    expect((await pub(b.auth)).status).toBe(200);
    expect((await pub()).status).toBe(200);
  });

  it('the user limit is shared across API instances (it lives in the store, not in the process)', async () => {
    const a = await makePatient(0);
    await statuses(3, () => pub(a.auth));
    // Another instance sees the same counter: it is a store key, not process memory.
    expect(await redis.get(`rl:global:user:${a.user._id}`)).toBe('3');
    expect((await pub(a.auth)).status).toBe(429);
  });

  it('a forged or expired token is counted against the IP, not a user', async () => {
    const forged = { Authorization: 'Bearer not.a.valid-token' };
    expect(await statuses(5, () => pub(forged))).toEqual([200, 200, 200, 200, 200]);
    expect((await pub(forged)).status).toBe(429);
    expect((await pub()).status).toBe(429); // the same IP bucket
  });

  it('webhooks and health checks are never limited', async () => {
    await statuses(5, () => pub());
    expect((await pub()).status).toBe(429);

    const hooks = await statuses(8, () =>
      request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').send('{"event":"payment.captured"}'),
    );
    expect(hooks.every((s) => s !== 429)).toBe(true);
    const agora = await statuses(3, () => request(app).post('/api/v1/webhooks/agora/call').send({}));
    expect(agora.every((s) => s !== 429)).toBe(true);
    const health = await statuses(3, () => request(app).get('/api/v1/health'));
    expect(health.every((s) => s !== 429)).toBe(true);
  });

  it('X-Forwarded-For is ignored without a trusted proxy, so a client cannot dodge the limit', async () => {
    app.set('trust proxy', false);
    for (let i = 0; i < 5; i++) expect((await pub({ 'X-Forwarded-For': `203.0.113.${i}` })).status).toBe(200);
    expect((await pub({ 'X-Forwarded-For': '203.0.113.99' })).status).toBe(429);
  });

  it('behind one trusted proxy, the address the proxy appended is the client', async () => {
    app.set('trust proxy', 1);
    await statuses(5, () => pub({ 'X-Forwarded-For': '198.51.100.7' }));
    expect((await pub({ 'X-Forwarded-For': '198.51.100.7' })).status).toBe(429);
    // A different client behind the same load balancer has its own quota.
    expect((await pub({ 'X-Forwarded-For': '198.51.100.8' })).status).toBe(200);
    // A spoofed left-most entry does not help: only the proxy's own (right-most) entry counts.
    expect((await pub({ 'X-Forwarded-For': '1.2.3.4, 198.51.100.7' })).status).toBe(429);
  });

  it('fails open when the store is down (logged), rather than refusing the whole API', async () => {
    redis.down = true;
    expect(await statuses(8, () => pub())).toEqual(Array(8).fill(200));
  });

  it('TRUST_PROXY parsing', () => {
    expect(parseTrustProxy(undefined, true)).toBe(1);
    expect(parseTrustProxy(undefined, false)).toBe(false);
    expect(parseTrustProxy('', true)).toBe(1);
    expect(parseTrustProxy('false', true)).toBe(false);
    expect(parseTrustProxy('0', true)).toBe(false);
    expect(parseTrustProxy('2', false)).toBe(2);
    expect(parseTrustProxy('true', false)).toBe(true);
    expect(parseTrustProxy('loopback, 10.0.0.0/8', false)).toBe('loopback, 10.0.0.0/8');
  });
});
