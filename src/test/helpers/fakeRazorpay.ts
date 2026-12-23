// A fixture-backed PaymentGateway for tests (Task 9.12): no network. Payments are filtered on
// created_at like GET /v1/payments and paged with count / skip; settlement recon rows are keyed by
// IST day. Failures can be injected per call to exercise outages, partial fetches and 401s.
import {
  GatewayOrder,
  GatewayPayment,
  GatewaySettlementItem,
  GatewayUnavailableError,
  PaymentGateway,
} from '../../shared/razorpay';

export const unreachable = () => new GatewayUnavailableError('unreachable', 503, 'Razorpay could not be reached (HTTP 503)');
export const keysRejected = () => new GatewayUnavailableError('keys_rejected', 401, 'Razorpay rejected the API keys (HTTP 401)');

export const fakePayment = (p: Partial<Omit<GatewayPayment, 'createdAt'>> & { id: string; createdAt: Date | number }): GatewayPayment => ({
  amountPaise: 50000,
  currency: 'INR',
  status: 'captured',
  orderId: null,
  amountRefundedPaise: 0,
  ...p,
  createdAt: typeof p.createdAt === 'number' ? p.createdAt : Math.floor(p.createdAt.getTime() / 1000),
});

export const fakeSettlementRow = (p: Partial<GatewaySettlementItem> & { entityId: string }): GatewaySettlementItem => ({
  type: 'payment',
  amountPaise: 50000,
  currency: 'INR',
  paymentId: p.type && p.type !== 'payment' ? null : p.entityId,
  orderId: null,
  settlementId: 'setl_fake',
  ...p,
});

export class FakeRazorpayGateway implements PaymentGateway {
  payments: GatewayPayment[] = [];
  /** Settlement recon rows by IST day (yyyy-MM-dd). */
  settlements: Record<string, GatewaySettlementItem[]> = {};
  listPaymentsCalls: Array<{ fromSec: number; toSec: number; count: number; skip: number }> = [];
  getPaymentCalls: string[] = [];
  settlementCalls: Array<{ year: number; month: number; day: number; count: number; skip: number }> = [];
  /** Throw on the listPayments call with this 0-based index (counted over the gateway's life), or on every call. */
  failListPaymentsAt: number | 'always' | null = null;
  failGetPayment: Error | null = null;
  failSettlements: Error | null = null;
  listError: () => Error = unreachable;
  /** Called after listPayments / before returning, to simulate a webhook landing mid-run. */
  onAfterList: (() => Promise<void>) | null = null;
  /** Replaces the lookup of getPayment (to simulate a webhook landing between classification and write). */
  onGetPayment: ((id: string) => Promise<GatewayPayment | null>) | null = null;
  orders = 0;

  async createOrder(input: { amountPaise: number; notes: Record<string, string> }): Promise<GatewayOrder> {
    this.orders += 1;
    return { id: `order_fake_${this.orders}_${Math.random().toString(36).slice(2, 8)}`, amountPaise: input.amountPaise, currency: 'INR' };
  }

  async listPayments(q: { fromSec: number; toSec: number; count: number; skip: number }): Promise<GatewayPayment[]> {
    const n = this.listPaymentsCalls.length;
    this.listPaymentsCalls.push(q);
    if (this.failListPaymentsAt === 'always' || this.failListPaymentsAt === n) throw this.listError();
    const page = this.payments
      .filter((p) => p.createdAt >= q.fromSec && p.createdAt <= q.toSec)
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(q.skip, q.skip + q.count);
    if (this.onAfterList) await this.onAfterList();
    return page;
  }

  async getPayment(id: string): Promise<GatewayPayment | null> {
    this.getPaymentCalls.push(id);
    if (this.failGetPayment) throw this.failGetPayment;
    if (this.onGetPayment) return this.onGetPayment(id);
    return this.payments.find((p) => p.id === id) ?? null;
  }

  async listSettlementRecon(q: { year: number; month: number; day: number; count: number; skip: number }): Promise<GatewaySettlementItem[]> {
    this.settlementCalls.push(q);
    if (this.failSettlements) throw this.failSettlements;
    const key = `${q.year}-${String(q.month).padStart(2, '0')}-${String(q.day).padStart(2, '0')}`;
    return (this.settlements[key] ?? []).slice(q.skip, q.skip + q.count);
  }
}
