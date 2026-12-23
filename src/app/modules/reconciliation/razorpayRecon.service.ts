// Task 9.12 — Razorpay reconciliation (decision 39). Worker only, at the end of the nightly job,
// before the alert run, so its findings go out in the same digest.
//
// Each IST day (00:00–24:00) is checked from two SEPARATE sources:
//   payments     GET /v1/payments by created_at over [day − 3 days, day end) (Razorpay documents no
//                capture timestamp, so the lookback catches late completions), plus our orders paid
//                (paidAt) during the day, each one looked up by ID when the list did not have it.
//   settlements  the settlement recon report for the day; payment rows compared on GROSS amount.
// A source writes findings only after it was fetched completely; a failure in one never blocks the
// other, and the day is reconciled only when both succeeded. Missed days are caught up, oldest first,
// at most 7 per run; older ones are skipped with one warning naming the range.
//
// Three CRITICAL mismatch types, matched on the Razorpay Payment ID:
//   (a) MISSING_IN_DB        success at Razorpay, not our order's payment (no order, or the order was
//                            already paid by another payment: the patient was charged twice)
//   (b) MISSING_AT_RAZORPAY  our paid order's payment is unknown to Razorpay (404 on a direct fetch)
//   (c) MISMATCH             same ID, but amount / currency / order / status / refund differ
// Report only: nothing here writes a wallet, ledger, earning or order. Just before a finding is
// written our order is read again, so a webhook that landed during the run is not a false alarm.
// Findings carry a dedupeKey of the observed difference: a re-run writes nothing new, a different
// later observation is a new finding (and a new notification).
//
// Razorpay unreachable, partial, or keys refused: no mismatch findings from that source, and ONE
// open warning condition (raiseCondition) instead of one per retry or per run.
import config from '../../config';
import { logger } from '../../../shared/logger';
import {
  activePaymentProvider,
  GatewayPayment,
  GatewaySettlementItem,
  GatewayUnavailableError,
  getPaymentGateway,
  PaymentGateway,
} from '../../../shared/razorpay';
import { addIstDays, istDay, istDaysBetween, previousIstDay } from '../../../shared/time';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { PAYMENT_ORDER_STATUS } from '../payment/paymentOrder.constants';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { FINDING_CONDITION, RECONCILIATION_SEVERITY } from '../reconciliationFinding/reconciliationFinding.constants';
import { findingService } from '../reconciliationFinding/finding.service';
import {
  RAZORPAY_MAX_PAGES,
  RAZORPAY_PAYMENTS_PAGE_SIZE,
  RAZORPAY_RECON_CHECK,
  RAZORPAY_RECON_LOOKBACK_DAYS,
  RAZORPAY_RECON_MAX_CATCHUP_DAYS,
  RAZORPAY_RECON_PAGE_SIZE,
} from './reconciliation.constants';
import { RazorpayReconDay } from './razorpayReconDay.model';

type Source = 'payments' | 'settlements';

/** What Razorpay showed for the payment, in the terms we compare. */
interface Observed {
  paymentId: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  /** null for a settlement row (the report carries no payment status). */
  status: string | null;
  amountRefundedPaise: number | null;
}

interface OrderLite {
  _id: unknown;
  status: string;
  amountPaise: number;
  razorpayOrderId: string;
  razorpayPaymentId: string | null;
}

interface Mismatch {
  checkName: string;
  reason: string;
  differences: string[];
  order: OrderLite | null;
}

/** A candidate finding: what Razorpay showed (or null: not found) and, for (b), our order. */
interface Candidate {
  source: Source;
  day: string;
  observed: Observed | null;
  /** (b) only: the paid order whose payment Razorpay does not know. */
  missingOrderId?: unknown;
  missingPaymentId?: string;
}

const SUCCESS_STATUSES = new Set(['captured', 'refunded']);
const ORDER_FIELDS = '_id status amountPaise razorpayOrderId razorpayPaymentId';

const toSeconds = (d: Date): number => Math.floor(d.getTime() / 1000);

const fromPayment = (p: GatewayPayment): Observed => ({
  paymentId: p.id,
  orderId: p.orderId,
  amountPaise: p.amountPaise,
  currency: p.currency,
  status: p.status,
  amountRefundedPaise: p.amountRefundedPaise,
});

const fromSettlement = (s: GatewaySettlementItem): Observed => ({
  paymentId: s.paymentId as string,
  orderId: s.orderId,
  amountPaise: s.amountPaise,
  currency: s.currency,
  status: null,
  amountRefundedPaise: null,
});

// ------------------------------------------------------------------ classification

/** Our orders for a Razorpay payment: the one holding its ID, and the one for its Razorpay order. */
const lookupOrders = async (o: Observed): Promise<{ byPayment: OrderLite | null; byOrder: OrderLite | null }> => {
  const [byPayment, byOrder] = await Promise.all([
    PaymentOrder.findOne({ razorpayPaymentId: o.paymentId }).select(ORDER_FIELDS).lean<OrderLite>(),
    o.orderId ? PaymentOrder.findOne({ razorpayOrderId: o.orderId }).select(ORDER_FIELDS).lean<OrderLite>() : null,
  ]);
  return { byPayment: byPayment ?? null, byOrder: byOrder ?? null };
};

/**
 * Compare one Razorpay observation with our records. null = it agrees, or it is not a success
 * (created / authorized / failed payments are not reconciled: decision 39 as confirmed 2026-12-23).
 */
const classify = (o: Observed, byPayment: OrderLite | null, byOrder: OrderLite | null): Mismatch | null => {
  if (byPayment) {
    const d: string[] = [];
    if (o.amountPaise !== byPayment.amountPaise) d.push('amount');
    if (o.currency !== 'INR') d.push('currency');
    if (o.orderId !== byPayment.razorpayOrderId) d.push('order_id');
    if (o.status !== null && o.status !== 'captured') d.push('status');
    if (o.amountRefundedPaise !== null && o.amountRefundedPaise > 0) d.push('refunded');
    if (byPayment.status !== PAYMENT_ORDER_STATUS.PAID) d.push('our_status');
    return d.length ? { checkName: RAZORPAY_RECON_CHECK.MISMATCH, reason: d.join('+'), differences: d, order: byPayment } : null;
  }
  // A settlement row is money Razorpay settled, so it is a success; a payment needs a success status.
  const success = o.status === null || SUCCESS_STATUSES.has(o.status) || (o.amountRefundedPaise ?? 0) > 0;
  if (!success) return null;
  if (!byOrder) {
    return { checkName: RAZORPAY_RECON_CHECK.MISSING_IN_DB, reason: 'no_order', differences: ['missing'], order: null };
  }
  if (byOrder.status === PAYMENT_ORDER_STATUS.PAID) {
    // The order was paid by a different payment: the patient was charged twice.
    return {
      checkName: RAZORPAY_RECON_CHECK.MISSING_IN_DB,
      reason: 'second_payment_for_paid_order',
      differences: ['second_payment'],
      order: byOrder,
    };
  }
  return { checkName: RAZORPAY_RECON_CHECK.MISMATCH, reason: 'our_status', differences: ['our_status'], order: byOrder };
};

const dedupeKey = (c: Candidate, m: Mismatch): string => {
  const src = c.source === 'payments' ? 'pay' : 'stl';
  if (!c.observed) return `rzp:${src}:${m.checkName}:${m.reason}:${c.missingPaymentId}:not_found`;
  const o = c.observed;
  return `rzp:${src}:${m.checkName}:${m.reason}:${o.paymentId}:${o.status ?? '-'}:${o.amountPaise}:${o.amountRefundedPaise ?? '-'}`;
};

/**
 * Re-read our order(s) and decide again, just before writing: a webhook that landed during the run
 * must not become a false alarm. Returns the mismatch that still holds, or null.
 */
const recheck = async (c: Candidate): Promise<Mismatch | null> => {
  if (!c.observed) {
    const order = await PaymentOrder.findById(c.missingOrderId).select(ORDER_FIELDS).lean<OrderLite>();
    if (!order || order.status !== PAYMENT_ORDER_STATUS.PAID || order.razorpayPaymentId !== c.missingPaymentId) return null;
    return { checkName: RAZORPAY_RECON_CHECK.MISSING_AT_RAZORPAY, reason: 'not_found', differences: ['missing'], order };
  }
  const { byPayment, byOrder } = await lookupOrders(c.observed);
  return classify(c.observed, byPayment, byOrder);
};

/** Write one finding. false when the same observation was already recorded (re-run). */
const writeFinding = async (c: Candidate, m: Mismatch, runAt: Date): Promise<boolean> => {
  const o = c.observed;
  const order = m.order;
  try {
    await ReconciliationFinding.create({
      runAt,
      checkName: m.checkName,
      severity: RECONCILIATION_SEVERITY.CRITICAL,
      entityType: 'PaymentOrder',
      entityId: order?._id ?? null,
      dedupeKey: dedupeKey(c, m),
      detail: {
        day: c.day,
        source: c.source,
        reason: m.reason,
        differences: m.differences,
        razorpayPaymentId: o?.paymentId ?? c.missingPaymentId ?? null,
        razorpayOrderId: o?.orderId ?? order?.razorpayOrderId ?? null,
        razorpayStatus: o ? o.status : 'not_found',
        ...(o ? { razorpayAmountPaise: o.amountPaise, razorpayCurrency: o.currency } : {}),
        ...(o && o.amountRefundedPaise !== null ? { razorpayRefundedPaise: o.amountRefundedPaise } : {}),
        paymentOrderId: order ? String(order._id) : null,
        ourStatus: order?.status ?? null,
        ...(order ? { ourAmountPaise: order.amountPaise, ourPaymentId: order.razorpayPaymentId } : {}),
      },
    });
    return true;
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return false;
    throw err;
  }
};

const writeAll = async (candidates: Candidate[], runAt: Date): Promise<number> => {
  let created = 0;
  for (const c of candidates) {
    const m = await recheck(c);
    if (m && (await writeFinding(c, m, runAt))) created += 1;
  }
  return created;
};

// ------------------------------------------------------------------ sources

/** Every page of a listing, or a GatewayUnavailableError: never a partial result. */
const fetchAll = async <T>(pageSize: number, page: (skip: number) => Promise<T[]>): Promise<T[]> => {
  const out: T[] = [];
  for (let i = 0; i < RAZORPAY_MAX_PAGES; i += 1) {
    const items = await page(i * pageSize);
    out.push(...items);
    if (items.length < pageSize) return out;
  }
  throw new GatewayUnavailableError('bad_response', null, `Razorpay listing exceeded ${RAZORPAY_MAX_PAGES} pages`);
};

/** Payments source for one day. Throws GatewayUnavailableError before writing anything. */
const reconcilePayments = async (gw: PaymentGateway, day: string, runAt: Date) => {
  const { start, end } = istDay(day);
  const from = istDay(addIstDays(day, -RAZORPAY_RECON_LOOKBACK_DAYS)).start;
  const listed = await fetchAll(RAZORPAY_PAYMENTS_PAGE_SIZE, (skip) =>
    gw.listPayments({ fromSec: toSeconds(from), toSec: toSeconds(end) - 1, count: RAZORPAY_PAYMENTS_PAGE_SIZE, skip }),
  );
  const byId = new Map(listed.map((p) => [p.id, p]));

  const candidates: Candidate[] = [];
  for (const p of byId.values()) {
    const o = fromPayment(p);
    const { byPayment, byOrder } = await lookupOrders(o);
    if (classify(o, byPayment, byOrder)) candidates.push({ source: 'payments', day, observed: o });
  }

  // Our side: orders paid during the day. One the listing did not carry is fetched by ID: 404 is (b),
  // found is compared like any other payment. A failed fetch aborts the source (no partial result).
  const paid = await PaymentOrder.find({
    provider: 'razorpay',
    status: PAYMENT_ORDER_STATUS.PAID,
    paidAt: { $gte: start, $lt: end },
    razorpayPaymentId: { $type: 'string' },
  })
    .select(ORDER_FIELDS)
    .lean<OrderLite[]>();
  let fetchedById = 0;
  for (const order of paid) {
    const pid = order.razorpayPaymentId as string;
    if (byId.has(pid)) continue;
    fetchedById += 1;
    const p = await gw.getPayment(pid);
    if (!p) {
      candidates.push({ source: 'payments', day, observed: null, missingOrderId: order._id, missingPaymentId: pid });
      continue;
    }
    const o = fromPayment(p);
    const { byOrder } = await lookupOrders(o);
    if (classify(o, order, byOrder)) candidates.push({ source: 'payments', day, observed: o });
  }

  // Fetched completely: now (and only now) write.
  const findings = await writeAll(candidates, runAt);
  return { listed: byId.size, ourPaid: paid.length, fetchedById, findings };
};

/** Settlement recon source for one day. An empty day is normal. */
const reconcileSettlements = async (gw: PaymentGateway, day: string, runAt: Date) => {
  const [year, month, dd] = day.split('-').map(Number);
  const items = await fetchAll(RAZORPAY_RECON_PAGE_SIZE, (skip) =>
    gw.listSettlementRecon({ year, month, day: dd, count: RAZORPAY_RECON_PAGE_SIZE, skip }),
  );
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const s of items) {
    if (s.type !== 'payment' || !s.paymentId || seen.has(s.paymentId)) continue;
    seen.add(s.paymentId);
    const o = fromSettlement(s);
    const { byPayment, byOrder } = await lookupOrders(o);
    if (classify(o, byPayment, byOrder)) candidates.push({ source: 'settlements', day, observed: o });
  }
  const findings = await writeAll(candidates, runAt);
  return { rows: items.length, payments: seen.size, findings };
};

// ------------------------------------------------------------------ days

/**
 * The days to reconcile now, oldest first. First run ever: the previous IST day only. Afterwards:
 * every day since the first one that is neither reconciled nor skipped (so a day that failed is
 * retried, even when a later day succeeded). More than the cap: the newest 7 are done, the older
 * ones are stamped skipped and ONE warning names the range.
 */
const daysToRun = async (now: Date, runAt: Date): Promise<{ days: string[]; skipped: string[] }> => {
  const yesterday = previousIstDay(now);
  const first = await RazorpayReconDay.findOne({}).sort({ day: 1 }).select('day').lean();
  if (!first || first.day > yesterday) return { days: [yesterday], skipped: [] };
  const settled = await RazorpayReconDay.find({
    day: { $gte: first.day, $lte: yesterday },
    $or: [{ completedAt: { $ne: null } }, { skippedAt: { $ne: null } }],
  })
    .select('day')
    .lean();
  const done = new Set(settled.map((d) => d.day));
  const pending = istDaysBetween(first.day, yesterday).filter((d) => !done.has(d));
  if (pending.length <= RAZORPAY_RECON_MAX_CATCHUP_DAYS) return { days: pending, skipped: [] };

  const skipped = pending.slice(0, pending.length - RAZORPAY_RECON_MAX_CATCHUP_DAYS);
  const days = pending.slice(-RAZORPAY_RECON_MAX_CATCHUP_DAYS);
  await RazorpayReconDay.bulkWrite(
    skipped.map((day) => ({
      updateOne: { filter: { day }, update: { $set: { skippedAt: runAt }, $setOnInsert: { day } }, upsert: true },
    })),
  );
  const fromDay = skipped[0];
  const toDay = skipped[skipped.length - 1];
  try {
    await ReconciliationFinding.create({
      runAt,
      checkName: RAZORPAY_RECON_CHECK.DAYS_SKIPPED,
      severity: RECONCILIATION_SEVERITY.WARNING,
      entityType: 'RazorpayReconDay',
      entityId: null,
      dedupeKey: `rzp:days_skipped:${fromDay}:${toDay}`,
      detail: {
        message: `Razorpay reconciliation skipped ${skipped.length} missed day(s), ${fromDay} to ${toDay} (IST): more than ${RAZORPAY_RECON_MAX_CATCHUP_DAYS} days were missed. Check them manually in the Razorpay dashboard.`,
        fromDay,
        toDay,
        days: skipped.length,
      },
    });
  } catch (err) {
    if ((err as { code?: number })?.code !== 11000) throw err;
  }
  logger.warn({ fromDay, toDay, days: skipped.length }, 'razorpay reconciliation skipped missed days beyond the cap');
  return { days, skipped };
};

export interface RazorpayReconStats {
  skippedReason: 'simulated' | 'not_configured' | null;
  days: Array<{ day: string; payments: 'done' | 'already' | 'failed' | 'not_run'; settlements: 'done' | 'already' | 'failed' | 'not_run'; completed: boolean; findings: number }>;
  skippedDays: string[];
  findings: number;
  failures: Array<{ source: Source; reason: string }>;
}

type SourceState = 'done' | 'already' | 'failed' | 'not_run';
type SourceResult = { state: SourceState; findings: number; stats?: Record<string, number>; error?: string };

const runSource = async (
  source: Source,
  fn: () => Promise<{ findings: number } & Record<string, number>>,
  down: Map<Source, GatewayUnavailableError>,
  day: string,
): Promise<SourceResult> => {
  if (down.has(source)) return { state: 'not_run', findings: 0 }; // already failed this run: stop asking
  try {
    const stats = await fn();
    return { state: 'done', findings: stats.findings, stats };
  } catch (err) {
    if (err instanceof GatewayUnavailableError) {
      down.set(source, err);
      logger.warn({ day, source, reason: err.reason, httpStatus: err.httpStatus }, 'razorpay reconciliation source not fetched');
      return { state: 'failed', findings: 0, error: `${source}: ${err.message}` };
    }
    logger.error({ err, day, source }, 'razorpay reconciliation source failed');
    return { state: 'failed', findings: 0, error: `${source}: internal error` };
  }
};

/** One day, both sources (those not already done unless force). Re-run safe. */
const reconcileDay = async (
  day: string,
  opts: { gateway?: PaymentGateway; runAt?: Date; force?: boolean; down?: Map<Source, GatewayUnavailableError> } = {},
) => {
  const gw = opts.gateway ?? getPaymentGateway();
  const runAt = opts.runAt ?? new Date();
  const down = opts.down ?? new Map<Source, GatewayUnavailableError>();
  const rec = await RazorpayReconDay.findOneAndUpdate(
    { day },
    { $setOnInsert: { day }, $set: { lastRunAt: runAt }, $inc: { attempts: 1 } },
    { upsert: true, new: true },
  ).lean();

  const skip = (s: Source) => !opts.force && (s === 'payments' ? rec!.paymentsDoneAt : rec!.settlementsDoneAt);
  const pay: SourceResult = skip('payments')
    ? { state: 'already', findings: 0 }
    : await runSource('payments', () => reconcilePayments(gw, day, runAt), down, day);
  const stl: SourceResult = skip('settlements')
    ? { state: 'already', findings: 0 }
    : await runSource('settlements', () => reconcileSettlements(gw, day, runAt), down, day);

  const ok = (s: SourceState) => s === 'done' || s === 'already';
  const completed = ok(pay.state) && ok(stl.state);
  const errors = [pay.error, stl.error].filter(Boolean);
  await RazorpayReconDay.updateOne(
    { day },
    {
      $set: {
        ...(pay.state === 'done' ? { paymentsDoneAt: runAt, 'stats.payments': pay.stats } : {}),
        ...(stl.state === 'done' ? { settlementsDoneAt: runAt, 'stats.settlements': stl.stats } : {}),
        ...(completed ? { completedAt: rec!.completedAt ?? runAt } : {}),
        lastError: errors.length ? errors.join('; ') : null,
      },
    },
  );
  return { day, payments: pay.state, settlements: stl.state, completed, findings: pay.findings + stl.findings };
};

/** ONE warning per condition (raiseCondition), cleared when Razorpay answers again. */
const updateConditions = async (down: Map<Source, GatewayUnavailableError>, anyFetched: boolean, days: string[], runAt: Date) => {
  const errs = [...down.entries()];
  const rejected = errs.find(([, e]) => e.reason === 'keys_rejected' || e.reason === 'not_configured');
  const unavailable = errs.find(([, e]) => e.reason === 'unreachable' || e.reason === 'bad_response');

  if (rejected) {
    const [source, e] = rejected;
    await findingService.raiseCondition({
      conditionKey: FINDING_CONDITION.RAZORPAY_KEYS_REJECTED,
      checkName: FINDING_CONDITION.RAZORPAY_KEYS_REJECTED,
      severity: RECONCILIATION_SEVERITY.WARNING,
      now: runAt,
      detail: {
        message: e.reason === 'not_configured'
          ? 'Razorpay reconciliation cannot run: the Razorpay API keys are not configured.'
          : `Razorpay rejected the API keys (HTTP ${e.httpStatus}). Razorpay is not down: check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET. Nothing was reconciled.`,
        reason: e.reason,
        httpStatus: e.httpStatus,
        source,
        days,
      },
    });
  } else if (anyFetched) {
    await findingService.clearCondition(FINDING_CONDITION.RAZORPAY_KEYS_REJECTED, runAt);
  }

  if (unavailable) {
    const [source, e] = unavailable;
    await findingService.raiseCondition({
      conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE,
      checkName: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE,
      severity: RECONCILIATION_SEVERITY.WARNING,
      now: runAt,
      detail: {
        message: `Razorpay could not be read completely (${source}): ${e.message}. No payment was reported missing because of it; the day is retried on the next run.`,
        reason: e.reason,
        httpStatus: e.httpStatus,
        source,
        days,
      },
    });
  } else if (!rejected && anyFetched) {
    await findingService.clearCondition(FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE, runAt);
  }
};

/** The nightly entry point. Never throws for a Razorpay problem. */
const run = async (opts: { now?: Date; gateway?: PaymentGateway } = {}): Promise<RazorpayReconStats> => {
  const now = opts.now ?? new Date();
  const runAt = new Date();
  const stats: RazorpayReconStats = { skippedReason: null, days: [], skippedDays: [], findings: 0, failures: [] };

  if (!opts.gateway && activePaymentProvider() === 'simulated') {
    logger.info('razorpay reconciliation skipped: PAYMENT_PROVIDER=simulated, there is no Razorpay account to compare with');
    return { ...stats, skippedReason: 'simulated' };
  }
  if (!opts.gateway && (!config.razorpay.keyId || !config.razorpay.keySecret)) {
    logger.warn('razorpay reconciliation skipped: Razorpay API keys are not configured');
    if (config.NODE_ENV === 'production') {
      const down = new Map<Source, GatewayUnavailableError>([
        ['payments', new GatewayUnavailableError('not_configured', null, 'Razorpay keys are not configured')],
      ]);
      await updateConditions(down, false, [], runAt);
    }
    return { ...stats, skippedReason: 'not_configured' };
  }

  const gw = opts.gateway ?? getPaymentGateway();
  const { days, skipped } = await daysToRun(now, runAt);
  stats.skippedDays = skipped;
  const down = new Map<Source, GatewayUnavailableError>();
  for (const day of days) {
    const r = await reconcileDay(day, { gateway: gw, runAt, down });
    stats.days.push(r);
    stats.findings += r.findings;
  }
  stats.failures = [...down.entries()].map(([source, e]) => ({ source, reason: e.reason }));
  const anyFetched = stats.days.some((d) => d.payments === 'done' || d.settlements === 'done');
  await updateConditions(down, anyFetched, days, runAt);
  return stats;
};

export const razorpayReconService = { run, reconcileDay, classify, daysToRun };
