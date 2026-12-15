// Phase 9 Task 9.10 — nightly reconciliation checks 1–3. Real replica set.
import mongoose from 'mongoose';
import { useTestDb } from '../../../test/helpers/db';
import { User } from '../user/user.model';
import { Wallet } from '../wallet/wallet.model';
import { WalletLedger } from '../wallet/walletLedger.model';
import {
  WALLET_LEDGER_DIRECTION as DIR,
  WALLET_LEDGER_TYPE as TYPE,
} from '../wallet/walletLedger.constants';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { PAYMENT_ORDER_STATUS } from '../payment/paymentOrder.constants';
import { Call } from '../call/call.model';
import { CALL_STATUS, CALL_TIME_SLOT, PRESCRIPTION_STATUS } from '../call/call.constants';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { RECONCILIATION_SEVERITY } from '../reconciliationFinding/reconciliationFinding.constants';
import {
  RECONCILIATION_CHECK,
  RECONCILIATION_CRON_PATTERN,
  RECONCILIATION_QUEUE,
  RECONCILIATION_SCHEDULER_ID,
  RECONCILIATION_TZ,
} from './reconciliation.constants';
import { reconciliationService } from './reconciliation.service';

describe('Phase 9: nightly reconciliation checks 1–3', () => {
  useTestDb();

  let seq = 0;

  const makeUser = async () => {
    seq += 1;
    return User.create({
      name: `R${seq}`,
      email: `recon${seq}@example.com`,
      password: 'Str0ng-Passw0rd',
      role: 'patient',
      emailVerified: true,
    });
  };

  type Id = mongoose.Types.ObjectId | string;

  const makeWallet = async (userId: Id, balancePaise = 0) =>
    Wallet.create({ userId, balancePaise, lastLedgerEntryId: null });

  const makePaidOrder = async (opts: {
    userId: Id;
    walletId: Id;
    amountPaise?: number;
    ledgerEntryId?: Id | null;
  }) => {
    seq += 1;
    return PaymentOrder.create({
      userId: opts.userId,
      walletId: opts.walletId,
      amountPaise: opts.amountPaise ?? 10000,
      razorpayOrderId: `order_recon_${seq}_${Math.random().toString(36).slice(2, 8)}`,
      razorpayPaymentId: `pay_recon_${seq}_${Math.random().toString(36).slice(2, 8)}`,
      status: PAYMENT_ORDER_STATUS.PAID,
      signatureVerified: true,
      ledgerEntryId: opts.ledgerEntryId === undefined ? null : opts.ledgerEntryId,
      paidAt: new Date(),
    });
  };

  const makeCall = async (opts: {
    patientId: Id;
    grossPaise: number;
    isFreeShortCall?: boolean;
  }) => {
    seq += 1;
    const doctorId = new mongoose.Types.ObjectId();
    return Call.create({
      patientId: opts.patientId,
      doctorId,
      status: CALL_STATUS.COMPLETED,
      timeSlot: CALL_TIME_SLOT.DAY,
      isUrgent: false,
      ratePaisePerMin: 1000,
      maxAffordableSeconds: 600,
      agoraChannelName: `ch_recon_${seq}_${Math.random().toString(36).slice(2, 8)}`,
      agoraUidPatient: '1',
      agoraUidDoctor: '2',
      startedAt: new Date(),
      answeredAt: new Date(),
      endedAt: new Date(),
      durationSeconds: opts.isFreeShortCall ? 30 : 90,
      billedMinutes: opts.isFreeShortCall ? 0 : 2,
      isFreeShortCall: opts.isFreeShortCall ?? false,
      commissionPercentSnapshot: 20,
      grossPaise: opts.grossPaise,
      commissionPaise: Math.round(opts.grossPaise * 0.2),
      netPaise: opts.grossPaise - Math.round(opts.grossPaise * 0.2),
      prescriptionStatus: opts.isFreeShortCall
        ? PRESCRIPTION_STATUS.NOT_REQUIRED
        : PRESCRIPTION_STATUS.PENDING,
    });
  };

  const makeLedger = async (opts: {
    userId: Id;
    walletId: Id;
    type: string;
    direction: string;
    amountPaise: number;
    balanceAfterPaise: number;
    referenceType?: string;
    referenceId?: Id | null;
    createdAt?: Date;
  }) => {
    seq += 1;
    const [entry] = await WalletLedger.create([
      {
        userId: opts.userId,
        walletId: opts.walletId,
        type: opts.type,
        direction: opts.direction,
        amountPaise: opts.amountPaise,
        balanceAfterPaise: opts.balanceAfterPaise,
        idempotencyKey: `recon:${seq}:${Math.random().toString(36).slice(2, 10)}`,
        referenceType: opts.referenceType ?? '',
        referenceId: opts.referenceId ?? null,
        createdAt: opts.createdAt ?? new Date(),
      },
    ]);
    return entry;
  };

  const openFindings = (checkName: string, entityId?: unknown) =>
    ReconciliationFinding.find({
      checkName,
      resolvedAt: null,
      ...(entityId !== undefined ? { entityId } : {}),
    }).lean();

  // ------------------------------------------------------------------------------------
  // Scheduler contract (no Redis required — constants + registration shape)
  // ------------------------------------------------------------------------------------
  describe('scheduler configuration', () => {
    it('schedules daily at 02:00 Asia/Kolkata with a stable scheduler id', () => {
      expect(RECONCILIATION_CRON_PATTERN).toBe('0 2 * * *');
      expect(RECONCILIATION_TZ).toBe('Asia/Kolkata');
      expect(RECONCILIATION_SCHEDULER_ID).toBe('nightly-reconciliation');
      expect(RECONCILIATION_QUEUE).toBe('nightly-reconciliation');
    });
  });

  // ------------------------------------------------------------------------------------
  // Check 1
  // ------------------------------------------------------------------------------------
  describe('check 1 — paid order without ledger', () => {
    it('creates one critical finding for a paid order missing ledgerEntryId', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id);
      const order = await makePaidOrder({ userId: user._id, walletId: wallet._id, ledgerEntryId: null });

      const stats = await reconciliationService.runNightlyReconciliation();
      expect(stats.check1Findings).toBe(1);

      const findings = await openFindings(RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER, order._id);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe(RECONCILIATION_SEVERITY.CRITICAL);
      expect(findings[0].entityType).toBe('PaymentOrder');
      expect(findings[0].alertedAt).toBeNull();
      expect(findings[0].resolvedAt).toBeNull();
      expect(findings[0].detail).toMatchObject({
        paymentOrderId: String(order._id),
        amountPaise: order.amountPaise,
        reason: 'status_paid_without_ledgerEntryId',
      });
    });

    it('creates no finding when paid order has ledgerEntryId', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id);
      const ledger = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.TOPUP,
        direction: DIR.CREDIT,
        amountPaise: 10000,
        balanceAfterPaise: 10000,
      });
      // Keep cache aligned so check 3 does not fire on this fixture.
      await Wallet.updateOne(
        { _id: wallet._id },
        { $set: { balancePaise: 10000, lastLedgerEntryId: ledger._id } },
      );
      await makePaidOrder({
        userId: user._id,
        walletId: wallet._id,
        ledgerEntryId: ledger._id,
      });

      const before = await ReconciliationFinding.countDocuments({});
      await reconciliationService.runNightlyReconciliation();
      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER,
        }),
      ).toBe(0);
      expect(await ReconciliationFinding.countDocuments({})).toBe(before);
    });

    it('rerun does not duplicate an unresolved finding; does not credit or mutate order', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 0);
      const order = await makePaidOrder({ userId: user._id, walletId: wallet._id });

      await reconciliationService.runNightlyReconciliation();
      await reconciliationService.runNightlyReconciliation();

      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER,
          entityId: order._id,
          resolvedAt: null,
        }),
      ).toBe(1);

      const refreshed = (await PaymentOrder.findById(order._id).lean())!;
      expect(refreshed.status).toBe(PAYMENT_ORDER_STATUS.PAID);
      expect(refreshed.ledgerEntryId).toBeNull();
      expect(refreshed.amountPaise).toBe(order.amountPaise);

      const w = (await Wallet.findById(wallet._id).lean())!;
      expect(w.balancePaise).toBe(0);
      expect(await WalletLedger.countDocuments({ userId: user._id })).toBe(0);
    });
  });

  // ------------------------------------------------------------------------------------
  // Check 2
  // ------------------------------------------------------------------------------------
  describe('check 2 — call_charge vs grossPaise', () => {
    it('creates one warning finding when charge amount mismatches call grossPaise', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 5000);
      const call = await makeCall({ patientId: user._id, grossPaise: 2000 });
      const entry = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.CALL_CHARGE,
        direction: DIR.DEBIT,
        amountPaise: 1000,
        balanceAfterPaise: 4000,
        referenceType: 'call',
        referenceId: call._id,
      });

      const stats = await reconciliationService.runNightlyReconciliation();
      expect(stats.check2Findings).toBeGreaterThanOrEqual(1);

      const findings = await openFindings(RECONCILIATION_CHECK.CALL_CHARGE_GROSS_MISMATCH, call._id);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe(RECONCILIATION_SEVERITY.WARNING);
      expect(findings[0].detail).toMatchObject({
        callId: String(call._id),
        ledgerEntryId: String(entry._id),
        ledgerAmountPaise: 1000,
        callGrossPaise: 2000,
      });
    });

    it('creates no finding when charge matches grossPaise', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 3000);
      const call = await makeCall({ patientId: user._id, grossPaise: 2000 });
      await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.CALL_CHARGE,
        direction: DIR.DEBIT,
        amountPaise: 2000,
        balanceAfterPaise: 1000,
        referenceType: 'call',
        referenceId: call._id,
      });

      await reconciliationService.runNightlyReconciliation();
      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.CALL_CHARGE_GROSS_MISMATCH,
          entityId: call._id,
        }),
      ).toBe(0);
    });

    it('free call without a charge does not create a finding', async () => {
      const user = await makeUser();
      await makeWallet(user._id, 0);
      const call = await makeCall({ patientId: user._id, grossPaise: 0, isFreeShortCall: true });

      await reconciliationService.runNightlyReconciliation();
      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.CALL_CHARGE_GROSS_MISMATCH,
          $or: [{ entityId: call._id }, { 'detail.callId': String(call._id) }],
        }),
      ).toBe(0);
      expect(await WalletLedger.countDocuments({ referenceId: call._id })).toBe(0);
    });

    it('rerun does not duplicate; does not mutate Call or WalletLedger', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 5000);
      const call = await makeCall({ patientId: user._id, grossPaise: 2000 });
      const entry = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.CALL_CHARGE,
        direction: DIR.DEBIT,
        amountPaise: 500,
        balanceAfterPaise: 4500,
        referenceType: 'call',
        referenceId: call._id,
      });

      await reconciliationService.runNightlyReconciliation();
      await reconciliationService.runNightlyReconciliation();

      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.CALL_CHARGE_GROSS_MISMATCH,
          entityId: call._id,
          resolvedAt: null,
        }),
      ).toBe(1);

      const callAfter = (await Call.findById(call._id).lean())!;
      expect(callAfter.grossPaise).toBe(2000);
      const entryAfter = (await WalletLedger.findById(entry._id).lean())!;
      expect(entryAfter.amountPaise).toBe(500);
    });
  });

  // ------------------------------------------------------------------------------------
  // Check 3
  // ------------------------------------------------------------------------------------
  describe('check 3 — wallet cache vs newest ledger', () => {
    it('mismatched cache creates warning finding and rebuilds from newest ledger', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 999);
      const older = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.TOPUP,
        direction: DIR.CREDIT,
        amountPaise: 10000,
        balanceAfterPaise: 10000,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const newest = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.CALL_CHARGE,
        direction: DIR.DEBIT,
        amountPaise: 2000,
        balanceAfterPaise: 8000,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      await Wallet.updateOne(
        { _id: wallet._id },
        { $set: { balancePaise: 999, lastLedgerEntryId: older._id } },
      );

      const stats = await reconciliationService.runNightlyReconciliation();
      expect(stats.check3Findings).toBeGreaterThanOrEqual(1);
      expect(stats.cacheRebuilds).toBeGreaterThanOrEqual(1);

      const findings = await openFindings(RECONCILIATION_CHECK.WALLET_CACHE_MISMATCH, wallet._id);
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe(RECONCILIATION_SEVERITY.WARNING);
      expect(findings[0].resolvedAt).toBeNull();

      const rebuilt = (await Wallet.findById(wallet._id).lean())!;
      expect(rebuilt.balancePaise).toBe(8000);
      expect(String(rebuilt.lastLedgerEntryId)).toBe(String(newest._id));

      // Ledger untouched
      expect(await WalletLedger.countDocuments({ userId: user._id })).toBe(2);
      expect((await WalletLedger.findById(newest._id).lean())!.balanceAfterPaise).toBe(8000);
    });

    it('matching cache is not rewritten; successful rebuild does not resolve finding', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 0);
      const newest = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.TOPUP,
        direction: DIR.CREDIT,
        amountPaise: 5000,
        balanceAfterPaise: 5000,
      });
      await Wallet.updateOne(
        { _id: wallet._id },
        { $set: { balancePaise: 5000, lastLedgerEntryId: newest._id } },
      );
      const beforeUpdatedAt = (await Wallet.findById(wallet._id).lean())!.updatedAt;

      await new Promise((r) => setTimeout(r, 20));
      await reconciliationService.runNightlyReconciliation();

      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.WALLET_CACHE_MISMATCH,
          entityId: wallet._id,
        }),
      ).toBe(0);

      const after = (await Wallet.findById(wallet._id).lean())!;
      expect(after.balancePaise).toBe(5000);
      expect(String(after.lastLedgerEntryId)).toBe(String(newest._id));
      expect(new Date(after.updatedAt as Date).getTime()).toBe(
        new Date(beforeUpdatedAt as Date).getTime(),
      );
    });

    it('empty-ledger inconsistent wallet: finding + skip rebuild (balance unchanged)', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 7500);
      // lastLedgerEntryId left null; balance non-zero with no ledger rows

      await reconciliationService.runNightlyReconciliation();

      const findings = await openFindings(
        RECONCILIATION_CHECK.WALLET_EMPTY_LEDGER_INCONSISTENT,
        wallet._id,
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].severity).toBe(RECONCILIATION_SEVERITY.WARNING);

      const w = (await Wallet.findById(wallet._id).lean())!;
      expect(w.balancePaise).toBe(7500);
      expect(w.lastLedgerEntryId).toBeNull();
      expect(await WalletLedger.countDocuments({ userId: user._id })).toBe(0);
    });

    it('healthy empty wallet (0 + null last) creates no finding', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 0);

      await reconciliationService.runNightlyReconciliation();
      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.WALLET_EMPTY_LEDGER_INCONSISTENT,
          entityId: wallet._id,
        }),
      ).toBe(0);
    });

    it('rerun leaves cache consistent and does not duplicate open findings; does not resolve', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 1);
      const newest = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.TOPUP,
        direction: DIR.CREDIT,
        amountPaise: 3000,
        balanceAfterPaise: 3000,
      });
      await Wallet.updateOne(
        { _id: wallet._id },
        { $set: { balancePaise: 1, lastLedgerEntryId: null } },
      );

      await reconciliationService.runNightlyReconciliation();
      await reconciliationService.runNightlyReconciliation();

      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.WALLET_CACHE_MISMATCH,
          entityId: wallet._id,
          resolvedAt: null,
        }),
      ).toBe(1);

      const finding = (await openFindings(RECONCILIATION_CHECK.WALLET_CACHE_MISMATCH, wallet._id))[0];
      expect(finding.resolvedAt).toBeNull();
      expect(finding.resolvedBy).toBeNull();
      expect(finding.alertedAt).toBeNull();

      const w = (await Wallet.findById(wallet._id).lean())!;
      expect(w.balancePaise).toBe(3000);
      expect(String(w.lastLedgerEntryId)).toBe(String(newest._id));
    });
  });

  // ------------------------------------------------------------------------------------
  // General
  // ------------------------------------------------------------------------------------
  describe('general finding hygiene', () => {
    it('leaves existing resolved findings unchanged', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id);
      const order = await makePaidOrder({ userId: user._id, walletId: wallet._id });

      const resolved = await ReconciliationFinding.create({
        runAt: new Date('2025-01-01T00:00:00.000Z'),
        checkName: RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER,
        severity: RECONCILIATION_SEVERITY.CRITICAL,
        entityType: 'PaymentOrder',
        entityId: order._id,
        detail: { historical: true },
        alertedAt: new Date('2025-01-01T01:00:00.000Z'),
        resolvedAt: new Date('2025-01-02T00:00:00.000Z'),
        resolvedBy: user._id,
      });

      await reconciliationService.runNightlyReconciliation();

      const still = (await ReconciliationFinding.findById(resolved._id).lean())!;
      expect(still.resolvedAt).toEqual(resolved.resolvedAt);
      expect(String(still.resolvedBy)).toBe(String(user._id));
      expect(still.alertedAt).toEqual(resolved.alertedAt);
      expect(still.detail).toEqual({ historical: true });

      // New open finding created separately (resolved one does not block)
      expect(
        await ReconciliationFinding.countDocuments({
          checkName: RECONCILIATION_CHECK.PAID_ORDER_MISSING_LEDGER,
          entityId: order._id,
          resolvedAt: null,
        }),
      ).toBe(1);
    });

    it('does not mutate PaymentOrder / Call / WalletLedger on a full run with mixed issues', async () => {
      const user = await makeUser();
      const wallet = await makeWallet(user._id, 100);
      const order = await makePaidOrder({ userId: user._id, walletId: wallet._id });
      const call = await makeCall({ patientId: user._id, grossPaise: 2000 });
      const charge = await makeLedger({
        userId: user._id,
        walletId: wallet._id,
        type: TYPE.CALL_CHARGE,
        direction: DIR.DEBIT,
        amountPaise: 1500,
        balanceAfterPaise: 8500,
        referenceType: 'call',
        referenceId: call._id,
      });

      const orderSnap = (await PaymentOrder.findById(order._id).lean())!;
      const callSnap = (await Call.findById(call._id).lean())!;
      const chargeSnap = (await WalletLedger.findById(charge._id).lean())!;

      await reconciliationService.runNightlyReconciliation();

      expect(await PaymentOrder.findById(order._id).lean()).toEqual(orderSnap);
      expect(await Call.findById(call._id).lean()).toEqual(callSnap);
      expect(await WalletLedger.findById(charge._id).lean()).toEqual(chargeSnap);
    });
  });
});
