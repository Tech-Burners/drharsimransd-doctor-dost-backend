// Task 9.11 — alerting. Real replica set; the mailer is a test double (setAlertMailer).
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../../app';
import config from '../../config';
import { useTestDb } from '../../../test/helpers/db';
import { installDoubles, removeDoubles } from '../../../test/helpers/callFixtures';
import { issueTokenPair } from '../auth/auth.tokens';
import { User } from '../user/user.model';
import { Wallet } from '../wallet/wallet.model';
import { PaymentOrder } from '../payment/paymentOrder.model';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { AlertDigest } from '../reconciliationFinding/alertDigest.model';
import { FINDING_CONDITION } from '../reconciliationFinding/reconciliationFinding.constants';
import { findingService } from '../reconciliationFinding/finding.service';
import { OutboxEvent } from '../outbox/outbox.model';
import { outboxService } from '../outbox/outbox.service';
import { outboxHandlers } from '../outbox/outbox.handlers';
import { Notification } from '../notification/notification.model';
import {
  AlertEmail, AlertMailer, AlertMailerNotConfiguredError, alertRecipients, getAlertMailer, setAlertMailer,
} from '../../../shared/alertMailer';
import { buildOpenApiDocument } from '../../../shared/openapi';
import { alertService } from './alert.service';
import { reconciliationService } from './reconciliation.service';

class FakeMailer implements AlertMailer {
  readonly mode = 'smtp';
  sent: AlertEmail[] = [];
  failWith: Error | null = null;
  async send(email: AlertEmail): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push(email);
  }
}

describe('Task 9.11: alerting', () => {
  useTestDb();
  let mailer: FakeMailer;
  const saved = { ...config.alerts };

  beforeEach(() => {
    installDoubles();
    mailer = new FakeMailer();
    setAlertMailer(mailer);
    Object.assign(config.alerts, {
      emailTo: 'alerts@example.com, second@example.com',
      dashboardUrl: 'https://admin.example.com/',
      maxFindingsPerDigest: 200,
    });
  });
  afterEach(() => {
    setAlertMailer(null);
    Object.assign(config.alerts, saved);
  });
  afterAll(removeDoubles);

  const admin = async () => {
    const u = await User.create({ name: 'Admin', email: `alert-admin-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'admin' });
    return { user: u, auth: { Authorization: `Bearer ${(await issueTokenPair(u)).accessToken}` } };
  };
  const finding = (over: Record<string, unknown> = {}) =>
    ReconciliationFinding.create({
      runAt: new Date(),
      checkName: 'paid_order_missing_ledger',
      severity: 'critical',
      entityType: 'PaymentOrder',
      entityId: new mongoose.Types.ObjectId(),
      detail: { razorpayPaymentId: 'pay_ABC123', amountPaise: 123450 },
      ...over,
    });
  const drain = () => outboxService.drain(outboxHandlers, { now: new Date(Date.now() + 1000) });

  it('ONE digest per run for every unresolved critical / warning finding, with type, Payment ID, amounts and a dashboard link', async () => {
    const c = await finding();
    const w = await finding({ checkName: 'wallet_cache_mismatch', severity: 'warning', entityType: 'Wallet', detail: { cachedPaise: 500, ledgerPaise: 700 } });
    await finding({ severity: 'info', checkName: 'info_only' });
    await finding({ checkName: 'already_resolved', resolvedAt: new Date() });

    const stats = await alertService.runAlerts();
    expect(stats).toMatchObject({ emailed: 2, emailStatus: 'sent', errors: 0, deferred: 0 });
    expect(mailer.sent).toHaveLength(1);
    const email = mailer.sent[0];
    expect(email.to).toEqual(['alerts@example.com', 'second@example.com']);
    expect(email.subject).toBe('[DoctorDost] 1 critical, 1 warning findings');
    // critical first
    expect(email.text.indexOf('[CRITICAL] paid_order_missing_ledger')).toBeLessThan(email.text.indexOf('[WARNING] wallet_cache_mismatch'));
    expect(email.text).toContain('Payment ID: pay_ABC123');
    expect(email.text).toContain('amountPaise ₹1,234.5');
    expect(email.text).toContain('cachedPaise ₹5, ledgerPaise ₹7');
    expect(email.text).toContain(`Finding ID: ${String(c._id)}  https://admin.example.com/findings/${String(c._id)}`);
    expect(email.html).toContain(`<a href="https://admin.example.com/findings/${String(w._id)}">`);
    expect(email.text).not.toContain('info_only');
    expect(email.text).not.toContain('already_resolved');

    const digest = (await AlertDigest.findById(stats.digestId).lean())!;
    expect(digest).toMatchObject({ emailStatus: 'sent', counts: { critical: 1, warning: 1 }, recipients: ['alerts@example.com', 'second@example.com'] });
    for (const f of [c, w]) {
      const after = (await ReconciliationFinding.findById(f._id).lean())!;
      expect(after.alertedAt).toBeTruthy();
      expect(String(after.alertDigestId)).toBe(stats.digestId);
      expect(after.alertAttempts).toBe(1);
    }
  });

  it('a finding is never emailed twice; the next run emails only the NEW findings, and the history is kept', async () => {
    await finding();
    await alertService.runAlerts();
    expect(await alertService.runAlerts()).toMatchObject({ emailed: 0, digestId: null });
    expect(mailer.sent).toHaveLength(1);

    const fresh = await finding({ detail: { razorpayPaymentId: 'pay_NEW', amountPaise: 999 } });
    const s = await alertService.runAlerts();
    expect(s.emailed).toBe(1);
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[1].text).toContain('pay_NEW');
    expect(mailer.sent[1].text).not.toContain('pay_ABC123');
    expect((await AlertDigest.findById(s.digestId).lean())!.findingIds.map(String)).toEqual([String(fresh._id)]);
    expect(await AlertDigest.countDocuments({})).toBe(2);
  });

  it('provider failure: nothing crashes, findings stay unalerted, the next run retries; the in-app notice is not repeated', async () => {
    const a = await admin();
    const f = await finding();
    mailer.failWith = new Error('SMTP 421 try later');

    const s1 = await alertService.runAlerts();
    expect(s1).toMatchObject({ emailed: 0, emailStatus: 'failed', notified: 1, errors: 1 });
    const after1 = (await ReconciliationFinding.findById(f._id).lean())!;
    expect(after1).toMatchObject({ alertedAt: null, alertAttempts: 1, lastAlertError: 'SMTP 421 try later' });
    expect(after1.notifiedAt).toBeTruthy();
    expect((await AlertDigest.findById(s1.digestId).lean())!).toMatchObject({ emailStatus: 'failed', emailError: 'SMTP 421 try later' });

    mailer.failWith = null;
    const s2 = await alertService.runAlerts();
    expect(s2).toMatchObject({ emailed: 1, emailStatus: 'sent', notified: 0 });
    expect((await ReconciliationFinding.findById(f._id).lean())!).toMatchObject({ alertAttempts: 2, lastAlertError: null });

    await drain();
    const notes = await Notification.find({ userId: a.user._id }).lean();
    expect(notes).toHaveLength(1); // once, although the email went out on the second run
    expect(notes[0]).toMatchObject({ type: 'system', title: 'Critical reconciliation findings' });
    expect(notes[0].body).toMatch(/1 critical, 0 warning: paid_order_missing_ledger\. The alert email failed and will be retried\./);
  });

  it('a mailer that is not configured counts as a failure (retried next run), never a crash', async () => {
    await finding();
    mailer.failWith = new AlertMailerNotConfiguredError('ALERT_EMAIL_TO is not configured');
    await expect(alertService.runAlerts()).resolves.toMatchObject({ emailStatus: 'failed' });
    expect(await ReconciliationFinding.countDocuments({ alertedAt: null })).toBe(1);
  });

  it('the SMTP mailer refuses to send without configuration (before any network call)', async () => {
    Object.assign(config.alerts, { mode: 'smtp', emailTo: '' });
    setAlertMailer(null);
    const smtp = getAlertMailer();
    expect(smtp.mode).toBe('smtp');
    await expect(smtp.send({ to: [], subject: 's', text: 't', html: 'h' })).rejects.toBeInstanceOf(AlertMailerNotConfiguredError);
  });

  it('log mode (dev / test) logs instead of sending and stamps the findings as alerted', async () => {
    Object.assign(config.alerts, { mode: 'log' });
    setAlertMailer(null);
    expect(getAlertMailer().mode).toBe('log');
    await finding();
    const s = await alertService.runAlerts();
    expect(s).toMatchObject({ emailed: 1, emailStatus: 'logged' });
    expect((await AlertDigest.findById(s.digestId).lean())!.mode).toBe('log');
  });

  it('recipients come from config (comma-separated), invalid entries dropped', () => {
    expect(alertRecipients('a@example.com, nope ,b@example.org,')).toEqual(['a@example.com', 'b@example.org']);
    expect(alertRecipients('')).toEqual([]);
  });

  it('caps the findings per digest; the rest go in the next run', async () => {
    config.alerts.maxFindingsPerDigest = 2;
    await finding();
    await finding();
    await finding({ severity: 'warning' });
    const s1 = await alertService.runAlerts();
    expect(s1).toMatchObject({ emailed: 2, deferred: 1 });
    expect(mailer.sent[0].text).toContain('1 more finding(s) are waiting');
    expect(await alertService.runAlerts()).toMatchObject({ emailed: 1, deferred: 0 });
  });

  it('Razorpay API down: ONE warning while it stays down; a new outage after recovery warns again', async () => {
    const raise = () =>
      findingService.raiseCondition({
        conditionKey: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE,
        checkName: FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE,
        severity: 'warning',
        detail: { error: 'ETIMEDOUT' },
      });
    expect((await raise()).created).toBe(true);
    expect((await raise()).created).toBe(false);
    await Promise.all([raise(), raise()]);
    expect(await ReconciliationFinding.countDocuments({ conditionKey: 'razorpay_api_unavailable' })).toBe(1);
    expect((await ReconciliationFinding.findOne({ conditionKey: 'razorpay_api_unavailable' }).lean())!.occurrences).toBe(4);

    expect(await alertService.runAlerts()).toMatchObject({ emailed: 1 });
    await raise(); // still down: no new finding, no new email
    expect(await alertService.runAlerts()).toMatchObject({ emailed: 0 });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].text).toContain('[WARNING] razorpay_api_unavailable');

    expect(await findingService.clearCondition(FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE)).toBe(true);
    expect(await findingService.clearCondition(FINDING_CONDITION.RAZORPAY_API_UNAVAILABLE)).toBe(false);
    expect((await raise()).created).toBe(true); // a new outage
    expect(await alertService.runAlerts()).toMatchObject({ emailed: 1 });
    expect(mailer.sent).toHaveLength(2);
  });

  it('end to end: a nightly reconciliation finding is emailed with its Payment ID and amount', async () => {
    const user = await User.create({ name: 'P', email: `alert-p-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'patient' });
    const wallet = await Wallet.create({ userId: user._id, balancePaise: 0, lastLedgerEntryId: null });
    await PaymentOrder.create({
      userId: user._id, walletId: wallet._id, amountPaise: 50000, razorpayOrderId: 'order_E2E', razorpayPaymentId: 'pay_E2E',
      status: 'paid', signatureVerified: true, ledgerEntryId: null, paidAt: new Date(),
    });
    await reconciliationService.runNightlyReconciliation();
    const s = await alertService.runAlerts();
    expect(s.emailed).toBeGreaterThanOrEqual(1);
    expect(mailer.sent[0].text).toContain('Payment ID: pay_E2E');
    expect(mailer.sent[0].text).toMatch(/amountPaise ₹500/);
  });

  it('in-app: one notice per active admin per run, through the outbox', async () => {
    await admin();
    await admin();
    await finding();
    await alertService.runAlerts();
    expect(await OutboxEvent.countDocuments({ type: 'alert.digest_admin_notice' })).toBe(2);
    await finding();
    await alertService.runAlerts();
    expect(await OutboxEvent.countDocuments({ type: 'alert.digest_admin_notice' })).toBe(4);
  });

  describe('admin routes', () => {
    it('GET /admin/findings (filters), /admin/findings/:id, /admin/alert-digests; admin only; in OpenAPI', async () => {
      const a = await admin();
      const c = await finding();
      await finding({ severity: 'warning', checkName: 'wallet_cache_mismatch' });
      await alertService.runAlerts();
      await finding({ severity: 'warning', checkName: 'later' });

      const all = await request(app).get('/api/v1/admin/findings').set(a.auth);
      expect(all.status).toBe(200);
      expect(all.body.meta.total).toBe(3);
      const unalerted = await request(app).get('/api/v1/admin/findings').query({ alerted: 'false' }).set(a.auth);
      expect(unalerted.body.data.map((f: { checkName: string }) => f.checkName)).toEqual(['later']);
      expect((await request(app).get('/api/v1/admin/findings').query({ severity: 'critical' }).set(a.auth)).body.meta.total).toBe(1);
      expect((await request(app).get('/api/v1/admin/findings').query({ severity: 'bad' }).set(a.auth)).status).toBe(400);

      const one = await request(app).get(`/api/v1/admin/findings/${c._id}`).set(a.auth);
      expect(one.status).toBe(200);
      expect(one.body.data.alertedAt).toBeTruthy();
      expect((await request(app).get(`/api/v1/admin/findings/${new mongoose.Types.ObjectId()}`).set(a.auth)).status).toBe(404);

      const digests = await request(app).get('/api/v1/admin/alert-digests').set(a.auth);
      expect(digests.status).toBe(200);
      expect(digests.body.data).toHaveLength(1);
      expect(digests.body.data[0]).toMatchObject({ emailStatus: 'sent', counts: { critical: 1, warning: 1 } });

      const patient = await User.create({ name: 'X', email: `alert-x-${Math.random()}@example.com`, password: 'Str0ng-Passw0rd', role: 'patient' });
      const pAuth = { Authorization: `Bearer ${(await issueTokenPair(patient)).accessToken}` };
      for (const p of ['findings', `findings/${c._id}`, 'alert-digests']) {
        expect((await request(app).get(`/api/v1/admin/${p}`).set(pAuth)).status).toBe(403);
        expect((await request(app).get(`/api/v1/admin/${p}`)).status).toBe(401);
      }
      const paths = buildOpenApiDocument().paths;
      for (const p of ['/admin/findings', '/admin/findings/{id}', '/admin/alert-digests']) expect(paths[p]?.get).toBeDefined();
    });
  });
});
