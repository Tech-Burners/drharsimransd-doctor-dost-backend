// Razorpay access behind a small interface so tests (and a future provider swap) never
// touch the network. Orders are created with Razorpay's REST API directly; webhook
// signatures are verified here on the RAW request bytes.
//
// NOT verified against the real Razorpay API: no credentials were available. See
// PROGRESS.md for the manual checks.
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import httpStatus from 'http-status';
import config from '../app/config';
import AppError from '../app/error/AppError';
import { logger } from './logger';

export interface GatewayOrder {
  id: string;
  amountPaise: number;
  currency: string;
}

/** A Razorpay payment entity, as the reconciliation (9.12) reads it. Amounts in paise. */
export interface GatewayPayment {
  id: string;
  amountPaise: number;
  currency: string;
  /** created | authorized | captured | refunded | failed */
  status: string;
  orderId: string | null;
  amountRefundedPaise: number;
  /** Unix seconds. Razorpay documents no capture timestamp, only creation. */
  createdAt: number;
}

/** One row of the settlement recon report (GET /v1/settlements/recon/combined). Amounts in paise. */
export interface GatewaySettlementItem {
  entityId: string;
  /** payment | refund | transfer | adjustment */
  type: string;
  /** Gross amount of the transaction (before fee and tax). */
  amountPaise: number;
  currency: string;
  /** entity_id for a payment row (Razorpay leaves payment_id null there), else payment_id. */
  paymentId: string | null;
  orderId: string | null;
  settlementId: string | null;
}

export interface PaymentGateway {
  createOrder(input: { amountPaise: number; notes: Record<string, string> }): Promise<GatewayOrder>;
  /** One page of GET /v1/payments, filtered on created_at (unix seconds). count <= 100. */
  listPayments(q: { fromSec: number; toSec: number; count: number; skip: number }): Promise<GatewayPayment[]>;
  /** GET /v1/payments/:id; null when Razorpay answers 404. */
  getPayment(id: string): Promise<GatewayPayment | null>;
  /** One page of the settlement recon report for a day. count <= 1000. */
  listSettlementRecon(q: { year: number; month: number; day: number; count: number; skip: number }): Promise<GatewaySettlementItem[]>;
}

/**
 * Razorpay could not answer a read completely. reason keys_rejected = 401/403 (never retried);
 * unreachable = network, timeout, 429 or 5xx after the retries; bad_response = an answer we cannot
 * trust (other 4xx, malformed body). The reconciliation treats every one as "no data", never as
 * "no payments".
 */
export class GatewayUnavailableError extends Error {
  constructor(
    readonly reason: 'unreachable' | 'keys_rejected' | 'not_configured' | 'bad_response',
    readonly httpStatus: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayUnavailableError';
  }
}

const API_BASE = 'https://api.razorpay.com/v1';
const ORDERS_URL = `${API_BASE}/orders`;
const TIMEOUT_MS = 10000;
const READ_RETRY_DELAYS_MS = [1000, 3000];

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const parsePayment = (raw: unknown): GatewayPayment => {
  const p = (raw ?? {}) as Record<string, unknown>;
  const refunded = p.amount_refunded ?? 0;
  if (typeof p.id !== 'string' || !isInt(p.amount) || typeof p.currency !== 'string' || typeof p.status !== 'string' || !isInt(refunded) || !isInt(p.created_at)) {
    throw new GatewayUnavailableError('bad_response', null, 'razorpay payment entity is malformed');
  }
  return {
    id: p.id,
    amountPaise: p.amount,
    currency: p.currency,
    status: p.status,
    orderId: strOrNull(p.order_id),
    amountRefundedPaise: refunded,
    createdAt: p.created_at,
  };
};

const parseSettlementItem = (raw: unknown): GatewaySettlementItem => {
  const s = (raw ?? {}) as Record<string, unknown>;
  if (typeof s.entity_id !== 'string' || typeof s.type !== 'string' || !isInt(s.amount)) {
    throw new GatewayUnavailableError('bad_response', null, 'razorpay settlement recon item is malformed');
  }
  return {
    entityId: s.entity_id,
    type: s.type,
    amountPaise: s.amount,
    currency: typeof s.currency === 'string' ? s.currency : 'INR',
    paymentId: s.type === 'payment' ? s.entity_id : strOrNull(s.payment_id),
    orderId: strOrNull(s.order_id),
    settlementId: strOrNull(s.settlement_id),
  };
};

const collectionItems = (json: unknown): unknown[] => {
  const items = (json as { items?: unknown })?.items;
  if (!Array.isArray(items)) throw new GatewayUnavailableError('bad_response', null, 'razorpay collection without items');
  return items;
};

export interface RazorpayGatewayOptions {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: number[];
}

export class RazorpayGateway implements PaymentGateway {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retryDelaysMs: number[];

  constructor(opts: RazorpayGatewayOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.retryDelaysMs = opts.retryDelaysMs ?? READ_RETRY_DELAYS_MS;
  }

  /**
   * GET with Basic auth. Retries network errors, timeouts, 429 and 5xx; never 401/403. Returns
   * null on 404 when allowed. Logs the path, HTTP status and Razorpay's error code only: never
   * the key, the auth header or a response body.
   */
  private async getJson(path: string, allow404 = false): Promise<unknown | null> {
    const { keyId, keySecret } = config.razorpay;
    if (!keyId || !keySecret) throw new GatewayUnavailableError('not_configured', null, 'Razorpay keys are not configured');
    const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
    const route = path.split('?')[0];
    for (let attempt = 0; ; attempt += 1) {
      let status: number | null = null;
      try {
        const res = await this.fetchFn(`${API_BASE}${path}`, {
          method: 'GET',
          headers: { Authorization: auth },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        status = res.status;
        if (res.ok) {
          const json = await res.json().catch(() => undefined);
          if (json === undefined) throw new GatewayUnavailableError('bad_response', status, 'razorpay answered a body that is not JSON');
          return json;
        }
        const code = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? null;
        if (status === 404 && allow404) return null;
        if (status === 401 || status === 403) {
          logger.error({ route, status, code }, 'razorpay rejected the API keys');
          throw new GatewayUnavailableError('keys_rejected', status, `Razorpay rejected the API keys (HTTP ${status})`);
        }
        if (status !== 429 && status < 500) {
          logger.error({ route, status, code }, 'razorpay rejected a read');
          throw new GatewayUnavailableError('bad_response', status, `Razorpay answered HTTP ${status}`);
        }
        logger.warn({ route, status, code, attempt }, 'razorpay read failed, may retry');
      } catch (err) {
        if (err instanceof GatewayUnavailableError) throw err;
        logger.warn({ route, attempt, errName: (err as Error)?.name }, 'razorpay read did not reach the API, may retry');
      }
      if (attempt >= this.retryDelaysMs.length) {
        throw new GatewayUnavailableError('unreachable', status, `Razorpay could not be reached${status ? ` (HTTP ${status})` : ''}`);
      }
      await this.sleep(this.retryDelaysMs[attempt]);
    }
  }

  async listPayments(q: { fromSec: number; toSec: number; count: number; skip: number }): Promise<GatewayPayment[]> {
    const json = await this.getJson(`/payments?from=${q.fromSec}&to=${q.toSec}&count=${q.count}&skip=${q.skip}`);
    return collectionItems(json).map(parsePayment);
  }

  async getPayment(id: string): Promise<GatewayPayment | null> {
    const json = await this.getJson(`/payments/${encodeURIComponent(id)}`, true);
    return json === null ? null : parsePayment(json);
  }

  async listSettlementRecon(q: { year: number; month: number; day: number; count: number; skip: number }): Promise<GatewaySettlementItem[]> {
    const mm = String(q.month).padStart(2, '0');
    const json = await this.getJson(`/settlements/recon/combined?year=${q.year}&month=${mm}&day=${q.day}&count=${q.count}&skip=${q.skip}`);
    return collectionItems(json).map(parseSettlementItem);
  }

  async createOrder(input: { amountPaise: number; notes: Record<string, string> }): Promise<GatewayOrder> {
    const { keyId, keySecret } = config.razorpay;
    if (!keyId || !keySecret) {
      throw new AppError(httpStatus.SERVICE_UNAVAILABLE, 'Payments are not configured');
    }
    let res: Response;
    try {
      res = await fetch(ORDERS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        },
        body: JSON.stringify({
          amount: input.amountPaise,
          currency: 'INR',
          receipt: `ord_${randomUUID().replace(/-/g, '').slice(0, 30)}`,
          notes: input.notes,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      logger.error({ err }, 'razorpay order request failed');
      throw new AppError(httpStatus.BAD_GATEWAY, 'Could not reach the payment provider. Please try again.');
    }
    const json = (await res.json().catch(() => null)) as { id?: string; amount?: number; currency?: string } | null;
    if (!res.ok || !json || typeof json.id !== 'string') {
      logger.error({ status: res.status }, 'razorpay rejected the order');
      throw new AppError(httpStatus.BAD_GATEWAY, 'The payment provider could not create the order.');
    }
    if (json.amount !== input.amountPaise || json.currency !== 'INR') {
      logger.error({ orderId: json.id }, 'razorpay order amount or currency differs from the request');
      throw new AppError(httpStatus.BAD_GATEWAY, 'The payment provider returned an unexpected order.');
    }
    return { id: json.id, amountPaise: json.amount, currency: json.currency };
  }
}

/** The prefix of every simulated order id, so one can never be mistaken for a Razorpay order. */
export const SIMULATED_ORDER_PREFIX = 'order_sim_';

/**
 * PAYMENT_PROVIDER=simulated (development only): makes the order locally, no network. The order is
 * finished by POST /dev/payments/:orderId/simulate, which feeds a Razorpay-shaped event to the
 * same crediting code as the webhook. Refused in production.
 */
export class SimulatedGateway implements PaymentGateway {
  constructor(production = config.NODE_ENV === 'production') {
    if (production) throw new Error('SimulatedGateway is for development only and is refused in production');
  }
  async createOrder(input: { amountPaise: number; notes: Record<string, string> }): Promise<GatewayOrder> {
    return { id: `${SIMULATED_ORDER_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 20)}`, amountPaise: input.amountPaise, currency: 'INR' };
  }
  // Nothing to reconcile against: the 9.12 job skips before calling these in simulated mode.
  async listPayments(): Promise<GatewayPayment[]> {
    throw new Error('The simulated payment provider has no Razorpay reports');
  }
  async getPayment(): Promise<GatewayPayment | null> {
    throw new Error('The simulated payment provider has no Razorpay reports');
  }
  async listSettlementRecon(): Promise<GatewaySettlementItem[]> {
    throw new Error('The simulated payment provider has no Razorpay reports');
  }
}

/** The provider new orders are created with. */
export const activePaymentProvider = (): 'razorpay' | 'simulated' => config.payments.provider;

let gateway: PaymentGateway | null = null;
export const getPaymentGateway = (): PaymentGateway =>
  (gateway ??= activePaymentProvider() === 'simulated' ? new SimulatedGateway() : new RazorpayGateway());
/** Tests inject a gateway. Pass null to restore the real one. */
export const setPaymentGateway = (g: PaymentGateway | null): void => {
  gateway = g;
};

/**
 * HMAC-SHA256 of the exact bytes received, hex, compared in constant time. Fails closed:
 * a missing secret, header or non-Buffer body is "not verified".
 */
export const verifyWebhookSignature = (
  rawBody: unknown,
  signature: string | undefined,
  secret: string | undefined,
): boolean => {
  if (!secret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};
