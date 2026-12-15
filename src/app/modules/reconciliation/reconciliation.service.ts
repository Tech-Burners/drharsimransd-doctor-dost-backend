// Nightly reconciliation checks 1–3 (Phase 9 Task 9.10).
// Authoritative money records are never rewritten. Check 3 may repair Wallet cache only.
// Findings are append-only for open issues; never auto-resolve or set alertedAt.
import { Types } from 'mongoose';
import { logger } from '../../../shared/logger';
import { Call } from '../call/call.model';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { PAYMENT_ORDER_STATUS } from '../payment/paymentOrder.constants';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { RECONCILIATION_SEVERITY } from '../reconciliationFinding/reconciliationFinding.constants';
import { Wallet } from '../wallet/wallet.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import { WALLET_LEDGER_TYPE } from '../wallet/walletLedger.constants';
import { RECONCILIATION_CHECK } from './reconciliation.constants';

export type ReconciliationStats = {
  runAt: Date;
  check1Findings: number;
  check2Findings: number;
  check3Findings: number;
  cacheRebuilds: number;
  errors: number;
};

/**
 * At most one unresolved finding per (checkName, entityId).
 * Matches the payment-webhook convention (exists then create). Concurrent races may
 * still insert two opens without a unique index — same limitation as existing writers.
 */
const recordOpenFinding = async (input: {
  checkName: string;
  severity: 'warning' | 'critical';
  entityType: string;
  entityId: Types.ObjectId | null;
  detail: Record<string, unknown>;
  runAt: Date;
}): Promise<boolean> => {
  const openFilter: Record<string, unknown> = {
    checkName: input.checkName,
    resolvedAt: null,
  };
  if (input.entityId) openFilter.entityId = input.entityId;
  else openFilter.entityId = null;

  if (await ReconciliationFinding.exists(openFilter)) return false;

  await ReconciliationFinding.create({
    runAt: input.runAt,
    checkName: input.checkName,
    severity: input.severity,
    entityType: input.entityType,
    entityId: input.entityId,
    detail: input.detail,
    alertedAt: null,
    resolvedAt: null,
    resolvedBy: null,
  });
  return true;
};

/** Check 1: paid PaymentOrder with no ledgerEntryId. Report only. */
const runCheck1 = async (runAt: Date): Promise<number> => {
  let created = 0;
  const cursor = PaymentOrder.find({
    status: PAYMENT_ORDER_STATUS.PAID,
    $or: [{ ledgerEntryId: null }, { ledgerEntryId: { $exists: false } }],
  })
    .select('_id userId amountPaise razorpayOrderId razorpayPaymentId paidAt')
    .lean()
    .cursor();

  for await (const order of cursor) {
    const wrote = await recordOpenFinding({
      checkName: RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER,
      severity: RECONCILIATION_SEVERITY.CRITICAL,
      entityType: 'PaymentOrder',
      entityId: order._id as Types.ObjectId,
      detail: {
        paymentOrderId: String(order._id),
        userId: String(order.userId),
        amountPaise: order.amountPaise,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: order.razorpayPaymentId,
        paidAt: order.paidAt,
        reason: 'status_paid_without_ledgerEntryId',
      },
      runAt,
    });
    if (wrote) created += 1;
  }
  return created;
};

/**
 * Check 2: existing call_charge rows whose amountPaise !== Call.grossPaise.
 * Linkage: referenceType === 'call' and referenceId → Call._id (finalize convention).
 * Does not flag missing charges or free calls without a charge row.
 */
const runCheck2 = async (runAt: Date): Promise<number> => {
  let created = 0;
  const cursor = WalletLedger.find({
    type: WALLET_LEDGER_TYPE.CALL_CHARGE,
    referenceType: 'call',
    referenceId: { $ne: null },
  })
    .select('_id userId amountPaise referenceId idempotencyKey')
    .lean()
    .cursor();

  for await (const entry of cursor) {
    const callId = entry.referenceId as Types.ObjectId;
    const call = await Call.findById(callId).select('grossPaise isFreeShortCall status').lean();
    // Safe linkage only: without a Call there is no grossPaise to compare. Do not invent
    // a separate finding for a missing Call (Task 9.10 review).
    if (!call) {
      logger.warn(
        { ledgerEntryId: String(entry._id), callId: String(callId) },
        'reconciliation check 2 skipped: call_charge has no linked Call',
      );
      continue;
    }

    if (entry.amountPaise === call.grossPaise) continue;

    const wrote = await recordOpenFinding({
      checkName: RECONCILIATION_CHECK.CALL_CHARGE_GROSS_MISMATCH,
      severity: RECONCILIATION_SEVERITY.WARNING,
      entityType: 'Call',
      entityId: callId,
      detail: {
        callId: String(callId),
        ledgerEntryId: String(entry._id),
        ledgerAmountPaise: entry.amountPaise,
        callGrossPaise: call.grossPaise,
        isFreeShortCall: call.isFreeShortCall,
        callStatus: call.status,
        reason: 'call_charge_amount_ne_grossPaise',
      },
      runAt,
    });
    if (wrote) created += 1;
  }
  return created;
};

const newestLedgerForUser = (userId: Types.ObjectId) =>
  WalletLedger.findOne({ userId }).sort({ createdAt: -1, _id: -1 }).lean();

/**
 * Check 3: wallet cache vs newest ledger.
 * - With ledger: mismatch → finding + rebuild cache from newest entry (never resolve finding).
 * - No ledger but cache claims money or a last entry → finding, skip rebuild.
 * - No ledger, balance 0, lastLedgerEntryId null → healthy (ensureWallet); no finding.
 */
const runCheck3 = async (runAt: Date): Promise<{ findings: number; rebuilds: number }> => {
  let findings = 0;
  let rebuilds = 0;
  const cursor = Wallet.find({}).select('_id userId balancePaise lastLedgerEntryId').lean().cursor();

  for await (const wallet of cursor) {
    const newest = await newestLedgerForUser(wallet.userId as Types.ObjectId);

    if (!newest) {
      const inconsistent =
        wallet.balancePaise !== 0 || wallet.lastLedgerEntryId != null;
      if (!inconsistent) continue;

      const wrote = await recordOpenFinding({
        checkName: RECONCILIATION_CHECK.WALLET_EMPTY_LEDGER_INCONSISTENT,
        severity: RECONCILIATION_SEVERITY.WARNING,
        entityType: 'Wallet',
        entityId: wallet._id as Types.ObjectId,
        detail: {
          walletId: String(wallet._id),
          userId: String(wallet.userId),
          balancePaise: wallet.balancePaise,
          lastLedgerEntryId: wallet.lastLedgerEntryId ? String(wallet.lastLedgerEntryId) : null,
          reason: 'wallet_has_no_ledger_entries_but_cache_is_non_empty',
        },
        runAt,
      });
      if (wrote) findings += 1;
      continue;
    }

    const lastId = wallet.lastLedgerEntryId ? String(wallet.lastLedgerEntryId) : null;
    const newestId = String(newest._id);
    const balanceOk = wallet.balancePaise === newest.balanceAfterPaise;
    const pointerOk = lastId === newestId;
    if (balanceOk && pointerOk) continue;

    const wrote = await recordOpenFinding({
      checkName: RECONCILIATION_CHECK.WALLET_CACHE_MISMATCH,
      severity: RECONCILIATION_SEVERITY.WARNING,
      entityType: 'Wallet',
      entityId: wallet._id as Types.ObjectId,
      detail: {
        walletId: String(wallet._id),
        userId: String(wallet.userId),
        cacheBalancePaise: wallet.balancePaise,
        ledgerBalanceAfterPaise: newest.balanceAfterPaise,
        cacheLastLedgerEntryId: lastId,
        newestLedgerEntryId: newestId,
        reason: 'wallet_cache_disagree_with_newest_ledger',
      },
      runAt,
    });
    if (wrote) findings += 1;

    await Wallet.updateOne(
      { _id: wallet._id },
      {
        $set: {
          balancePaise: newest.balanceAfterPaise,
          lastLedgerEntryId: newest._id,
        },
      },
    );
    rebuilds += 1;
  }

  return { findings, rebuilds };
};

/** Full nightly run. Safe to retry; does not auto-resolve findings. */
export const runNightlyReconciliation = async (): Promise<ReconciliationStats> => {
  const runAt = new Date();
  const stats: ReconciliationStats = {
    runAt,
    check1Findings: 0,
    check2Findings: 0,
    check3Findings: 0,
    cacheRebuilds: 0,
    errors: 0,
  };

  try {
    stats.check1Findings = await runCheck1(runAt);
  } catch (err) {
    stats.errors += 1;
    logger.error({ err, check: 1 }, 'reconciliation check 1 failed');
  }

  try {
    stats.check2Findings = await runCheck2(runAt);
  } catch (err) {
    stats.errors += 1;
    logger.error({ err, check: 2 }, 'reconciliation check 2 failed');
  }

  try {
    const r = await runCheck3(runAt);
    stats.check3Findings = r.findings;
    stats.cacheRebuilds = r.rebuilds;
  } catch (err) {
    stats.errors += 1;
    logger.error({ err, check: 3 }, 'reconciliation check 3 failed');
  }

  return stats;
};

export const reconciliationService = {
  runNightlyReconciliation,
  recordOpenFinding,
  runCheck1,
  runCheck2,
  runCheck3,
};
