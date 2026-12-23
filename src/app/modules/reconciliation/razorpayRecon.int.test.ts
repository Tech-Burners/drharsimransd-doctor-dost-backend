// Task 9.12 — Razorpay reconciliation against the fixture-backed fake gateway. Real replica set.
import { Types } from 'mongoose';
import { fromZonedTime } from 'date-fns-tz';
import config from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import {
  FakeRazorpayGateway,
  fakePayment,
  fakeSettlementRow,
  keysRejected,
  unreachable,
} from '../../../test/helpers/fakeRazorpay';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { FINDING_CONDITION } from '../reconciliationFinding/reconciliationFinding.constants';
import { RAZORPAY_RECON_CHECK } from './reconciliation.constants';
import { RazorpayReconDay } from './razorpayReconDay.model';
import { razorpayReconService } from './razorpayRecon.service';
import { toDigestLine } from './alert.service';

const ist = (s: string) => fromZonedTime(s, 'Asia/Kolkata');
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
/** The nightly run at 02:00 IST on 23 Dec: the previous IST day is 2026-12-22. */
const NOW = ist('2026-12-23T02:00:00');
const DAY = '2026-12-22';
const IN_DAY = ist('2026-12-22T10:00:00');

let seq = 0;
const makeOrder = async (o: {
  status?: 'created' | 'paid' | 'failed';
  amountPaise?: number;
  paymentId?: string | null;
  paidAt?: Date | null;
  provider?: 'razorpay' | 'simulated';
  orderId?: string;
} = {}) => {
  const status = o.status ?? 'paid';
  seq += 1;
  return PaymentOrder.create({
    userId: new Types.ObjectId(),
    walletId: new Types.ObjectId(),
    amountPaise: o.amountPaise ?? 50000,
    provider: o.provider ?? 'razorpay',
    razorpayOrderId: o.orderId ?? `order_t${seq}`,
    razorpayPaymentId: o.paymentId ?? null,
    status,
    paidAt: o.paidAt !== undefined ? o.paidAt : status === 'paid' ? IN_DAY : null,
  });
};

const findings = (checkName?: string) =>
  ReconciliationFinding.find(checkName ? { checkName } : { dedupeKey: { $type: 'string' } }).sort({ _id: 1 }).lean();

describe('Task 9.12: Razorpay reconciliation', () => {
  useTestDb();
  let gw: FakeRazorpayGateway;
  const run = () => razorpayReconService.run({ now: NOW, gateway: gw });

  beforeEach(() => {
    gw = new FakeRazorpayGateway();
  });

  // ---------------------------------------------------------------- the three types
  it('a matching day writes nothing and is stored as reconciled', async () => {
    const o = await makeOrder({ paymentId: 'pay_ok' });
    gw.payments.push(fakePayment({ id: 'pay_ok', orderId: o.razorpayOrderId, createdAt: IN_DAY }));
    gw.settlements[DAY] = [fakeSettlementRow({ entityId: 'pay_ok', orderId: o.razorpayOrderId })];

    const stats = await run();
    expect(stats.findings).toBe(0);
    expect(await findings()).toHaveLength(0);
    const rec = await RazorpayReconDay.findOne({ day: DAY }).lean();
    expect(rec?.completedAt).toBeTruthy();
    expect(rec?.paymentsDoneAt).toBeTruthy();
    expect(rec?.settlementsDoneAt).toBeTruthy();
  });

  it('(a) a captured payment with no order in our DB is CRITICAL; failed / authorized ones are ignored', async () => {
    gw.payments.push(
      fakePayment({ id: 'pay_a', orderId: 'order_nowhere', amountPaise: 70000, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_failed', orderId: 'order_nowhere2', status: 'failed', createdAt: IN_DAY }),
      fakePayment({ id: 'pay_auth', orderId: 'order_nowhere3', status: 'authorized', createdAt: IN_DAY }),
    );
    await run();
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ checkName: RAZORPAY_RECON_CHECK.MISSING_IN_DB, severity: 'critical', entityId: null });
    expect(f[0].detail).toMatchObject({ reason: 'no_order', razorpayPaymentId: 'pay_a', razorpayAmountPaise: 70000, source: 'payments', day: DAY });
    // The digest shows the payment ID and the amount.
    const line = toDigestLine(f[0] as never);
    expect(line.paymentId).toBe('pay_a');
    expect(line.amounts.map((a) => a.field)).toContain('razorpayAmountPaise');
  });

  it('condition 1: a second captured payment on an order already paid by another is type (a)', async () => {
    const o = await makeOrder({ paymentId: 'pay_first' });
    gw.payments.push(
      fakePayment({ id: 'pay_first', orderId: o.razorpayOrderId, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_second', orderId: o.razorpayOrderId, createdAt: ist('2026-12-22T10:05:00') }),
    );
    await run();
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].checkName).toBe(RAZORPAY_RECON_CHECK.MISSING_IN_DB);
    expect(String(f[0].entityId)).toBe(String(o._id));
    expect(f[0].detail).toMatchObject({ reason: 'second_payment_for_paid_order', razorpayPaymentId: 'pay_second', ourPaymentId: 'pay_first' });
  });

  it('(b) our paid order whose payment Razorpay does not know (404 on a direct fetch)', async () => {
    const o = await makeOrder({ paymentId: 'pay_ghost' });
    await run();
    expect(gw.getPaymentCalls).toEqual(['pay_ghost']);
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ checkName: RAZORPAY_RECON_CHECK.MISSING_AT_RAZORPAY, severity: 'critical' });
    expect(String(f[0].entityId)).toBe(String(o._id));
    expect(f[0].detail).toMatchObject({ razorpayPaymentId: 'pay_ghost', razorpayStatus: 'not_found', ourAmountPaise: 50000 });
  });

  it('condition 5: a (b) candidate found by getPayment is compared on amount and status', async () => {
    const o = await makeOrder({ paymentId: 'pay_old', amountPaise: 50000 });
    // Created long before the lookback, so the listing does not carry it.
    gw.payments.push(fakePayment({ id: 'pay_old', orderId: o.razorpayOrderId, amountPaise: 40000, createdAt: ist('2026-12-01T10:00:00') }));
    await run();
    expect(gw.getPaymentCalls).toEqual(['pay_old']);
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].checkName).toBe(RAZORPAY_RECON_CHECK.MISMATCH);
    expect(f[0].detail).toMatchObject({ reason: 'amount', razorpayAmountPaise: 40000, ourAmountPaise: 50000 });
  });

  it('(c) amount, status, order and our-status differences', async () => {
    const amt = await makeOrder({ paymentId: 'pay_amt', amountPaise: 50000 });
    const ref = await makeOrder({ paymentId: 'pay_ref' });
    const unpaid = await makeOrder({ status: 'failed' });
    const otherOrder = await makeOrder({ paymentId: 'pay_ord' });
    gw.payments.push(
      fakePayment({ id: 'pay_amt', orderId: amt.razorpayOrderId, amountPaise: 5000, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_ref', orderId: ref.razorpayOrderId, status: 'refunded', amountRefundedPaise: 50000, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_cap', orderId: unpaid.razorpayOrderId, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_ord', orderId: 'order_other', createdAt: IN_DAY }),
    );
    void otherOrder;
    await run();
    const f = await findings(RAZORPAY_RECON_CHECK.MISMATCH);
    const by = Object.fromEntries(f.map((x) => [(x.detail as { razorpayPaymentId: string }).razorpayPaymentId, x.detail as { reason: string }]));
    expect(by.pay_amt.reason).toBe('amount');
    expect(by.pay_ref.reason).toBe('status+refunded');
    expect(by.pay_cap.reason).toBe('our_status');
    expect(by.pay_ord.reason).toBe('order_id');
    expect(f).toHaveLength(4);
    expect(f.every((x) => x.severity === 'critical')).toBe(true);
  });

  it('condition 4: a partial refund is flagged while the status is still captured', async () => {
    const o = await makeOrder({ paymentId: 'pay_part' });
    gw.payments.push(fakePayment({ id: 'pay_part', orderId: o.razorpayOrderId, status: 'captured', amountRefundedPaise: 10000, createdAt: IN_DAY }));
    await run();
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].detail).toMatchObject({ reason: 'refunded', razorpayStatus: 'captured', razorpayRefundedPaise: 10000 });
  });

  // ---------------------------------------------------------------- window
  it('IST day boundary: 00:00:00 IST belongs to the day, 23:59:59 the day before and 24:00 the next do not', async () => {
    await makeOrder({ paymentId: 'pay_before', paidAt: ist('2026-12-21T23:59:59') });
    await makeOrder({ paymentId: 'pay_start', paidAt: ist('2026-12-22T00:00:00') });
    await makeOrder({ paymentId: 'pay_last', paidAt: ist('2026-12-22T23:59:59') });
    await makeOrder({ paymentId: 'pay_after', paidAt: ist('2026-12-23T00:00:00') });
    await run(); // first run ever: only 2026-12-22
    expect(gw.getPaymentCalls.sort()).toEqual(['pay_last', 'pay_start']);
    expect(gw.listPaymentsCalls[0]).toMatchObject({
      fromSec: sec(ist('2026-12-19T00:00:00')), // 3-day lookback for late completions
      toSec: sec(ist('2026-12-23T00:00:00')) - 1,
      count: 100,
      skip: 0,
    });
    expect(gw.settlementCalls[0]).toMatchObject({ year: 2026, month: 12, day: 22 });
  });

  it('late completion: a payment created days earlier and captured later is reconciled; one before the lookback is not listed', async () => {
    const pending = await makeOrder({ status: 'created' });
    gw.payments.push(
      fakePayment({ id: 'pay_late', orderId: pending.razorpayOrderId, createdAt: ist('2026-12-19T09:00:00') }),
      fakePayment({ id: 'pay_too_old', orderId: 'order_ancient', createdAt: ist('2026-12-18T23:59:59') }),
    );
    await run();
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].detail).toMatchObject({ razorpayPaymentId: 'pay_late', reason: 'our_status', ourStatus: 'created' });
  });

  it('paging: every page is read (count 100, skip 0/100/200) before deciding', async () => {
    const docs = Array.from({ length: 250 }, (_, i) => ({
      userId: new Types.ObjectId(),
      walletId: new Types.ObjectId(),
      amountPaise: 50000,
      provider: 'razorpay',
      razorpayOrderId: `order_pg${i}`,
      razorpayPaymentId: `pay_pg${i}`,
      status: 'paid',
      paidAt: IN_DAY,
    }));
    await PaymentOrder.insertMany(docs);
    gw.payments = docs.map((d, i) => fakePayment({ id: d.razorpayPaymentId, orderId: d.razorpayOrderId, createdAt: sec(IN_DAY) + i }));
    await run();
    expect(gw.listPaymentsCalls.map((c) => c.skip)).toEqual([0, 100, 200]);
    expect(gw.getPaymentCalls).toEqual([]); // all found in the listing, none mistaken for (b)
    expect(await findings()).toHaveLength(0);
  });

  // ---------------------------------------------------------------- outage / partial
  it('outage: ONE warning across runs, no missing-payment findings, recovered later', async () => {
    await makeOrder({ paymentId: 'pay_unseen' }); // would be (b) if the outage were mistaken for "no payments"
    gw.failListPaymentsAt = 'always';
    gw.failSettlements = unreachable();

    await run();
    await run();
    expect(await findings()).toHaveLength(0);
    const cond = await ReconciliationFinding.find({ conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE }).lean();
    expect(cond).toHaveLength(1);
    expect(cond[0]).toMatchObject({ severity: 'warning', conditionOpen: true, occurrences: 2 });
    expect((await RazorpayReconDay.findOne({ day: DAY }).lean())?.completedAt).toBeNull();

    gw.failListPaymentsAt = null;
    gw.failSettlements = null;
    await run();
    const f = await findings();
    expect(f.map((x) => x.checkName)).toEqual([RAZORPAY_RECON_CHECK.MISSING_AT_RAZORPAY]);
    const after = await ReconciliationFinding.findOne({ conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE }).lean();
    expect(after).toMatchObject({ conditionOpen: false });
    expect(after?.resolvedAt).toBeTruthy();
    expect((await RazorpayReconDay.findOne({ day: DAY }).lean())?.completedAt).toBeTruthy();
  });

  it('partial fetch: a failure on page 2 writes nothing from payments', async () => {
    await makeOrder({ paymentId: 'pay_unseen' });
    gw.payments = Array.from({ length: 150 }, (_, i) => fakePayment({ id: `pay_x${i}`, orderId: `order_x${i}`, createdAt: sec(IN_DAY) + i }));
    gw.failListPaymentsAt = 1;
    await run();
    expect(gw.listPaymentsCalls).toHaveLength(2);
    expect(await findings()).toHaveLength(0); // 150 (a) candidates and one (b), none written
    expect((await RazorpayReconDay.findOne({ day: DAY }).lean())?.paymentsDoneAt).toBeNull();
  });

  it('a failed getPayment aborts the payments source: no partial findings', async () => {
    await makeOrder({ paymentId: 'pay_unseen' });
    gw.payments.push(fakePayment({ id: 'pay_a', orderId: 'order_nowhere', createdAt: IN_DAY }));
    gw.failGetPayment = unreachable();
    await run();
    expect(await findings()).toHaveLength(0);
  });

  it('condition 7: the sources are separate; settlements write while payments are down; the day completes only when both succeed', async () => {
    gw.failListPaymentsAt = 'always';
    gw.settlements[DAY] = [fakeSettlementRow({ entityId: 'pay_settled_unknown', orderId: 'order_nowhere', amountPaise: 30000 })];
    await run();
    let f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].detail).toMatchObject({ source: 'settlements', reason: 'no_order', razorpayAmountPaise: 30000 });
    let rec = await RazorpayReconDay.findOne({ day: DAY }).lean();
    expect(rec?.settlementsDoneAt).toBeTruthy();
    expect(rec?.paymentsDoneAt).toBeNull();
    expect(rec?.completedAt).toBeNull();

    gw.failListPaymentsAt = null;
    await run();
    expect(gw.settlementCalls).toHaveLength(1); // already done: not fetched again
    rec = await RazorpayReconDay.findOne({ day: DAY }).lean();
    expect(rec?.completedAt).toBeTruthy();
    f = await findings();
    expect(f).toHaveLength(1);
  });

  it('condition 7: settlements down do not block payment findings; an empty settlement day is normal', async () => {
    gw.payments.push(fakePayment({ id: 'pay_a', orderId: 'order_nowhere', createdAt: IN_DAY }));
    gw.failSettlements = unreachable();
    await run();
    expect(await findings()).toHaveLength(1);
    expect((await RazorpayReconDay.findOne({ day: DAY }).lean())?.completedAt).toBeNull();

    gw.failSettlements = null; // no rows for the day at all
    await run();
    expect((await RazorpayReconDay.findOne({ day: DAY }).lean())?.completedAt).toBeTruthy();
    const cond = await ReconciliationFinding.findOne({ conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE }).lean();
    expect(cond?.conditionOpen).toBe(false);
  });

  it('condition 9: 401/403 raises "keys rejected", not "Razorpay down"', async () => {
    gw.listError = keysRejected;
    gw.failListPaymentsAt = 'always';
    gw.failSettlements = keysRejected();
    await run();
    await run();
    const rejected = await ReconciliationFinding.find({ conditionKey: FINDING_CONDITION.RAZORPAY_KEYS_REJECTED }).lean();
    expect(rejected).toHaveLength(1);
    const msg = (rejected[0].detail as { message: string }).message;
    expect(msg).toMatch(/rejected the API keys/);
    expect(msg).toMatch(/not down/);
    expect(await ReconciliationFinding.countDocuments({ conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE })).toBe(0);
    expect(gw.listPaymentsCalls).toHaveLength(2); // one per run, the gateway does not retry a 401
  });

  // ---------------------------------------------------------------- correctness guards
  it('condition 6: an order paid by a webhook while Razorpay is being read is not reported', async () => {
    const o = await makeOrder({ status: 'created' });
    gw.payments.push(fakePayment({ id: 'pay_w', orderId: o.razorpayOrderId, createdAt: IN_DAY }));
    gw.onAfterList = async () => {
      gw.onAfterList = null;
      await PaymentOrder.updateOne({ _id: o._id }, { $set: { status: 'paid', razorpayPaymentId: 'pay_w', paidAt: new Date() } });
    };
    await run();
    expect(await findings()).toHaveLength(0);
  });

  it('condition 6: a candidate classified before the webhook is dropped by the re-read before writing', async () => {
    const o = await makeOrder({ status: 'created' });
    gw.payments.push(fakePayment({ id: 'pay_w2', orderId: o.razorpayOrderId, createdAt: IN_DAY }));
    // A paid order whose payment the listing lacks: its getPayment runs after pay_w2 was classified
    // as a mismatch and before anything is written. The webhook for pay_w2 commits right there.
    await makeOrder({ paymentId: 'pay_y' });
    gw.onGetPayment = async () => {
      await PaymentOrder.updateOne({ _id: o._id }, { $set: { status: 'paid', razorpayPaymentId: 'pay_w2', paidAt: new Date() } });
      return fakePayment({ id: 'pay_y', orderId: 'order_y_unrelated', createdAt: ist('2026-12-01T00:00:00') });
    };
    const r = await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    expect(r.payments).toBe('done');
    const f = await findings();
    // Only pay_y's own order mismatch remains; pay_w2 was re-read as paid and is not reported.
    expect(f.map((x) => (x.detail as { razorpayPaymentId: string }).razorpayPaymentId)).toEqual(['pay_y']);
  });

  it('condition 3 / re-run: the same day twice writes nothing new; a different observation is a new finding', async () => {
    const o = await makeOrder({ paymentId: 'pay_d' });
    gw.payments.push(fakePayment({ id: 'pay_d', orderId: o.razorpayOrderId, amountRefundedPaise: 10000, createdAt: IN_DAY }));
    await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    expect(await findings()).toHaveLength(1);

    // Later the refund grows to full: a different difference, a new finding.
    gw.payments[0] = { ...gw.payments[0], status: 'refunded', amountRefundedPaise: 50000 };
    await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    const f = await findings();
    expect(f).toHaveLength(2);
    expect(f.map((x) => (x.detail as { razorpayRefundedPaise: number }).razorpayRefundedPaise)).toEqual([10000, 50000]);
    // The earlier finding is kept (history), even after it is resolved.
    await ReconciliationFinding.updateOne({ _id: f[0]._id }, { $set: { resolvedAt: new Date() } });
    await razorpayReconService.reconcileDay(DAY, { gateway: gw, force: true });
    expect(await findings()).toHaveLength(2);
  });

  it('condition 8: settlement rows are compared on the gross amount; non-payment rows are ignored', async () => {
    const ok = await makeOrder({ paymentId: 'pay_s1', amountPaise: 50000 });
    const bad = await makeOrder({ paymentId: 'pay_s2', amountPaise: 50000 });
    gw.payments.push(
      fakePayment({ id: 'pay_s1', orderId: ok.razorpayOrderId, createdAt: IN_DAY }),
      fakePayment({ id: 'pay_s2', orderId: bad.razorpayOrderId, createdAt: IN_DAY }),
    );
    gw.settlements[DAY] = [
      fakeSettlementRow({ entityId: 'pay_s1', orderId: ok.razorpayOrderId, amountPaise: 50000 }), // gross equals, fee irrelevant
      fakeSettlementRow({ entityId: 'pay_s2', orderId: bad.razorpayOrderId, amountPaise: 48820 }), // a net figure is a mismatch
      fakeSettlementRow({ entityId: 'rfnd_1', type: 'refund', paymentId: 'pay_s1', amountPaise: 50000 }),
    ];
    await run();
    const f = await findings();
    expect(f).toHaveLength(1);
    expect(f[0].detail).toMatchObject({ source: 'settlements', reason: 'amount', razorpayPaymentId: 'pay_s2', razorpayAmountPaise: 48820 });
  });

  it('never moves money: ledger and orders are untouched; simulated orders are not compared', async () => {
    const o = await makeOrder({ status: 'created' });
    const sim = await makeOrder({ provider: 'simulated', paymentId: 'pay_sim_1' });
    gw.payments.push(fakePayment({ id: 'pay_cap', orderId: o.razorpayOrderId, createdAt: IN_DAY }));
    const before = await PaymentOrder.find({}).sort({ _id: 1 }).lean();
    await run();
    expect(await PaymentOrder.find({}).sort({ _id: 1 }).lean()).toEqual(before);
    expect(await WalletLedger.countDocuments({})).toBe(0);
    expect(gw.getPaymentCalls).not.toContain(sim.razorpayPaymentId);
    expect(await findings()).toHaveLength(1);
  });

  // ---------------------------------------------------------------- condition 2: missed days
  it('condition 2: first run does only the previous day', async () => {
    await run();
    expect((await RazorpayReconDay.find({}).lean()).map((d) => d.day)).toEqual([DAY]);
    expect(gw.settlementCalls).toHaveLength(1);
  });

  it('condition 2: missed days since the last success are run oldest first', async () => {
    await RazorpayReconDay.create({ day: '2026-12-18', completedAt: new Date(), paymentsDoneAt: new Date(), settlementsDoneAt: new Date() });
    await run();
    expect(gw.settlementCalls.map((c) => c.day)).toEqual([19, 20, 21, 22]);
    const done = await RazorpayReconDay.find({ completedAt: { $ne: null } }).sort({ day: 1 }).lean();
    expect(done.map((d) => d.day)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22']);
  });

  it('condition 2: a day that failed is retried even after a later day succeeded (only the failed source)', async () => {
    const t = new Date();
    await RazorpayReconDay.create({ day: '2026-12-20', completedAt: t, paymentsDoneAt: t, settlementsDoneAt: t });
    await RazorpayReconDay.create({ day: '2026-12-21', paymentsDoneAt: t, settlementsDoneAt: null, completedAt: null });
    await RazorpayReconDay.create({ day: '2026-12-22', completedAt: t, paymentsDoneAt: t, settlementsDoneAt: t });
    await run();
    expect(gw.settlementCalls.map((c) => c.day)).toEqual([21]);
    expect(gw.listPaymentsCalls).toHaveLength(0);
    expect((await RazorpayReconDay.findOne({ day: '2026-12-21' }).lean())?.completedAt).toBeTruthy();
  });

  it('condition 2: more than 7 missed days: the newest 7 run, ONE warning names the skipped range', async () => {
    await RazorpayReconDay.create({ day: '2026-12-01', completedAt: new Date() });
    const stats = await run();
    expect(gw.settlementCalls.map((c) => c.day)).toEqual([16, 17, 18, 19, 20, 21, 22]);
    expect(stats.skippedDays[0]).toBe('2026-12-02');
    expect(stats.skippedDays[stats.skippedDays.length - 1]).toBe('2026-12-15');
    const warn = await findings(RAZORPAY_RECON_CHECK.DAYS_SKIPPED);
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatchObject({ severity: 'warning' });
    expect(warn[0].detail).toMatchObject({ fromDay: '2026-12-02', toDay: '2026-12-15', days: 14 });
    expect((warn[0].detail as { message: string }).message).toMatch(/2026-12-02 to 2026-12-15/);

    await run(); // nothing pending any more: no second warning, nothing re-run
    expect(await findings(RAZORPAY_RECON_CHECK.DAYS_SKIPPED)).toHaveLength(1);
    expect(gw.settlementCalls).toHaveLength(7);
  });

  // ---------------------------------------------------------------- simulated mode
  it('simulated mode skips cleanly with a log line and touches nothing', async () => {
    const saved = config.payments.provider;
    config.payments.provider = 'simulated';
    try {
      const stats = await razorpayReconService.run({ now: NOW });
      expect(stats.skippedReason).toBe('simulated');
      expect(await RazorpayReconDay.countDocuments({})).toBe(0);
      expect(await ReconciliationFinding.countDocuments({})).toBe(0);
    } finally {
      config.payments.provider = saved;
    }
  });
});
