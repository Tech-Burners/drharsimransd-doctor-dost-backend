// Task 9.12 — RazorpayGateway read methods, with fetch stubbed (no network).
import config from '../app/config';
import { logger } from './logger';
import { GatewayUnavailableError, RazorpayGateway } from './razorpay';

const KEY_ID = 'rzp_test_KEYID123';
const KEY_SECRET = 'super-secret-value-123';

type Reply = { status: number; body?: unknown } | Error;
const stubFetch = (replies: Reply[]) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = replies.length > 1 ? replies.shift()! : replies[0];
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
};

const payment = (over: Record<string, unknown> = {}) => ({
  id: 'pay_1', entity: 'payment', amount: 50000, currency: 'INR', status: 'captured', order_id: 'order_1',
  amount_refunded: 0, captured: true, created_at: 1766400000, ...over,
});

describe('RazorpayGateway report reads (9.12)', () => {
  const saved = { ...config.razorpay };
  let logged: string[];
  let spies: jest.SpyInstance[];
  beforeEach(() => {
    Object.assign(config.razorpay, { keyId: KEY_ID, keySecret: KEY_SECRET });
    logged = [];
    spies = (['info', 'warn', 'error'] as const).map((lvl) =>
      jest.spyOn(logger, lvl).mockImplementation(((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      }) as never),
    );
  });
  afterEach(() => {
    Object.assign(config.razorpay, saved);
    spies.forEach((s) => s.mockRestore());
  });

  const gateway = (replies: Reply[]) => {
    const f = stubFetch(replies);
    const sleeps: number[] = [];
    const gw = new RazorpayGateway({ fetchFn: f.fn, sleep: async (ms) => void sleeps.push(ms), retryDelaysMs: [10, 20] });
    return { gw, calls: f.calls, sleeps };
  };

  it('lists payments with from/to/count/skip and Basic auth, parsing paise integers', async () => {
    const { gw, calls } = gateway([{ status: 200, body: { entity: 'collection', count: 1, items: [payment({ amount_refunded: 1000 })] } }]);
    const items = await gw.listPayments({ fromSec: 100, toSec: 200, count: 100, skip: 300 });
    expect(calls[0].url).toBe('https://api.razorpay.com/v1/payments?from=100&to=200&count=100&skip=300');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}`);
    expect(items).toEqual([{ id: 'pay_1', amountPaise: 50000, currency: 'INR', status: 'captured', orderId: 'order_1', amountRefundedPaise: 1000, createdAt: 1766400000 }]);
  });

  it('settlement recon: payment rows take entity_id as the payment id; gross amount kept', async () => {
    const { gw, calls } = gateway([{ status: 200, body: { entity: 'collection', count: 2, items: [
      { entity_id: 'pay_9', type: 'payment', amount: 50000, fee: 1180, tax: 180, credit: 48820, debit: 0, currency: 'INR', payment_id: null, order_id: 'order_9', settlement_id: 'setl_1' },
      { entity_id: 'rfnd_1', type: 'refund', amount: 50000, currency: 'INR', payment_id: 'pay_9', order_id: null, settlement_id: 'setl_1' },
    ] } }]);
    const rows = await gw.listSettlementRecon({ year: 2026, month: 3, day: 7, count: 100, skip: 0 });
    expect(calls[0].url).toBe('https://api.razorpay.com/v1/settlements/recon/combined?year=2026&month=03&day=7&count=100&skip=0');
    expect(rows[0]).toMatchObject({ paymentId: 'pay_9', amountPaise: 50000, type: 'payment' });
    expect(rows[1]).toMatchObject({ paymentId: 'pay_9', entityId: 'rfnd_1', type: 'refund' });
  });

  it('getPayment: 404 is null (not found), not an error', async () => {
    const { gw } = gateway([{ status: 404, body: { error: { code: 'BAD_REQUEST_ERROR' } } }]);
    await expect(gw.getPayment('pay_x')).resolves.toBeNull();
  });

  it('condition 9: 401 and 403 are not retried and read as keys rejected', async () => {
    for (const status of [401, 403]) {
      const { gw, calls, sleeps } = gateway([{ status, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'Authentication failed' } } }]);
      const err = await gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 }).catch((e) => e);
      expect(err).toBeInstanceOf(GatewayUnavailableError);
      expect(err).toMatchObject({ reason: 'keys_rejected', httpStatus: status });
      expect(err.message).toMatch(/rejected the API keys/);
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    }
  });

  it('5xx, 429 and network errors are retried, then unreachable', async () => {
    const { gw, calls, sleeps } = gateway([{ status: 503 }, { status: 429 }, new TypeError('fetch failed')]);
    const err = await gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 }).catch((e) => e);
    expect(err).toMatchObject({ reason: 'unreachable' });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it('a retry that succeeds returns the data', async () => {
    const { gw, calls } = gateway([{ status: 502 }, { status: 200, body: { entity: 'collection', count: 0, items: [] } }]);
    await expect(gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 })).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('a malformed body or a non-integer amount is bad_response, never an empty list', async () => {
    const a = gateway([{ status: 200, body: { entity: 'collection' } }]);
    await expect(a.gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 })).rejects.toMatchObject({ reason: 'bad_response' });
    const b = gateway([{ status: 200, body: { items: [payment({ amount: 499.5 })] } }]);
    await expect(b.gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 })).rejects.toMatchObject({ reason: 'bad_response' });
  });

  it('missing keys: not_configured, no request made', async () => {
    Object.assign(config.razorpay, { keyId: undefined, keySecret: undefined });
    const { gw, calls } = gateway([{ status: 200, body: { items: [] } }]);
    await expect(gw.getPayment('pay_1')).rejects.toMatchObject({ reason: 'not_configured' });
    expect(calls).toHaveLength(0);
  });

  it('never logs the key secret, the key id or the auth header', async () => {
    const { gw } = gateway([{ status: 500 }, { status: 401, body: { error: { code: 'BAD_REQUEST_ERROR' } } }]);
    await gw.listPayments({ fromSec: 1, toSec: 2, count: 100, skip: 0 }).catch(() => undefined);
    expect(logged.length).toBeGreaterThan(0);
    const all = logged.join('\n');
    const basic = Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64');
    expect(all).not.toContain(KEY_SECRET);
    expect(all).not.toContain(KEY_ID);
    expect(all).not.toContain(basic);
  });
});
