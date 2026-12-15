// Task 9.11 — alerting. Runs at the end of the nightly reconciliation job (same job, no second
// scheduler). For every unresolved CRITICAL or WARNING finding:
//
//   email    ONE digest per run to config.alerts.emailTo (decision 38: the client's admin address,
//            from env). On success each finding is stamped alertedAt + alertDigestId, so it is never
//            emailed again; the next run's NEW findings go in a new digest (history in AlertDigest).
//            On failure (provider error, not configured) the findings stay unalerted, alertAttempts
//            and lastAlertError record it, and the next run retries. Never throws.
//   in-app   one notice per active admin per run through the outbox; findings are stamped
//            notifiedAt, independently of the email, so a failed email never repeats the notice.
//
// A condition (e.g. the Razorpay API down, see finding.service raiseCondition) has one open finding
// until it clears, so it is emailed once, not every night.
import { Types } from 'mongoose';
import config from '../../config';
import { logger } from '../../../shared/logger';
import { AlertEmail, AlertMailer, alertRecipients, getAlertMailer } from '../../../shared/alertMailer';
import { ReconciliationFinding } from '../reconciliationFinding/reconciliationFinding.model';
import { ALERTED_SEVERITIES } from '../reconciliationFinding/reconciliationFinding.constants';
import { ALERT_EMAIL_STATUS, AlertDigest, TAlertEmailStatus } from '../reconciliationFinding/alertDigest.model';
import { outboxService } from '../outbox/outbox.service';
import { OUTBOX_EVENT_TYPE } from '../outbox/outbox.model';
import { formatRupees } from '../outbox/outbox.handlers';
import { User } from '../user/user.model';
import { USER_ROLE, USER_STATUS } from '../user/user.constants';

type FindingRow = {
  _id: Types.ObjectId;
  runAt: Date;
  checkName: string;
  severity: string;
  entityType?: string;
  entityId: Types.ObjectId | null;
  detail: unknown;
  occurrences?: number;
  lastSeenAt?: Date | null;
  alertedAt: Date | null;
  notifiedAt?: Date | null;
};

export interface DigestLine {
  findingId: string;
  severity: string;
  type: string;
  paymentId: string | null;
  amounts: Array<{ field: string; paise: number; display: string }>;
  entity: string | null;
  occurrences: number;
  runAt: Date;
  link: string | null;
}

/** One finding, flattened for the digest. Payment ID and every *Paise amount from its detail. */
export const toDigestLine = (f: FindingRow, dashboardUrl: string = config.alerts.dashboardUrl): DigestLine => {
  const detail = (f.detail && typeof f.detail === 'object' ? f.detail : {}) as Record<string, unknown>;
  const paymentId =
    (typeof detail.razorpayPaymentId === 'string' && detail.razorpayPaymentId) ||
    (typeof detail.paymentId === 'string' && detail.paymentId) ||
    null;
  const amounts = Object.entries(detail)
    .filter(([k, v]) => /Paise$/.test(k) && typeof v === 'number' && Number.isSafeInteger(v))
    .map(([k, v]) => ({ field: k, paise: v as number, display: formatRupees(v as number) }));
  const base = dashboardUrl.replace(/\/+$/, '');
  return {
    findingId: String(f._id),
    severity: f.severity,
    type: f.checkName,
    paymentId,
    amounts,
    entity: f.entityType ? `${f.entityType}${f.entityId ? ` ${String(f.entityId)}` : ''}` : null,
    occurrences: f.occurrences ?? 1,
    runAt: f.runAt,
    link: base ? `${base}/findings/${String(f._id)}` : null,
  };
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const buildDigestEmail = (
  lines: DigestLine[],
  counts: { critical: number; warning: number },
  deferred: number,
  recipients: string[],
  now: Date,
): AlertEmail => {
  const subject = `[DoctorDost] ${counts.critical} critical, ${counts.warning} warning finding${lines.length === 1 ? '' : 's'}`;
  const amountsText = (l: DigestLine) => (l.amounts.length ? l.amounts.map((a) => `${a.field} ${a.display}`).join(', ') : '-');
  const more = deferred > 0 ? `\n${deferred} more finding(s) are waiting and will be sent in the next digest.` : '';

  const text = [
    `Reconciliation / system findings, run ${now.toISOString()}`,
    `${counts.critical} critical, ${counts.warning} warning. Nothing was credited or refunded automatically.`,
    '',
    ...lines.map((l) =>
      [
        `[${l.severity.toUpperCase()}] ${l.type}`,
        `  Payment ID: ${l.paymentId ?? '-'}`,
        `  Amounts: ${amountsText(l)}`,
        `  Entity: ${l.entity ?? '-'}`,
        ...(l.occurrences > 1 ? [`  Seen ${l.occurrences} times`] : []),
        `  Finding ID: ${l.findingId}${l.link ? `  ${l.link}` : ''}`,
      ].join('\n'),
    ),
    more,
  ].join('\n');

  const rows = lines
    .map(
      (l) =>
        `<tr><td>${escapeHtml(l.severity.toUpperCase())}</td><td>${escapeHtml(l.type)}</td>` +
        `<td>${escapeHtml(l.paymentId ?? '-')}</td><td>${escapeHtml(amountsText(l))}</td>` +
        `<td>${escapeHtml(l.entity ?? '-')}</td>` +
        `<td>${l.link ? `<a href="${escapeHtml(l.link)}">${escapeHtml(l.findingId)}</a>` : escapeHtml(l.findingId)}</td></tr>`,
    )
    .join('');
  const html =
    `<p>Reconciliation / system findings, run ${escapeHtml(now.toISOString())}.</p>` +
    `<p><strong>${counts.critical} critical, ${counts.warning} warning.</strong> Nothing was credited or refunded automatically.</p>` +
    `<table border="1" cellpadding="4" cellspacing="0"><thead><tr><th>Severity</th><th>Type</th><th>Payment ID</th><th>Amounts</th><th>Entity</th><th>Finding</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    (deferred > 0 ? `<p>${deferred} more finding(s) are waiting and will be sent in the next digest.</p>` : '');

  return { to: recipients, subject, text, html };
};

export interface AlertRunStats {
  emailed: number;
  notified: number;
  deferred: number;
  emailStatus: TAlertEmailStatus | null;
  digestId: string | null;
  errors: number;
}

const unresolvedAlerted = { resolvedAt: null, severity: { $in: [...ALERTED_SEVERITIES] } };
// 'critical' < 'warning' alphabetically: critical first, then oldest first.
const ORDER = { severity: 1, runAt: 1, _id: 1 } as const;
const FIELDS = '_id runAt checkName severity entityType entityId detail occurrences lastSeenAt alertedAt notifiedAt';

const countBySeverity = (rows: FindingRow[]) => ({
  critical: rows.filter((r) => r.severity === 'critical').length,
  warning: rows.filter((r) => r.severity === 'warning').length,
});

/** Worker-only. Never throws: every failure is logged and counted. */
const runAlerts = async (now: Date = new Date(), mailer: AlertMailer = getAlertMailer()): Promise<AlertRunStats> => {
  const stats: AlertRunStats = { emailed: 0, notified: 0, deferred: 0, emailStatus: null, digestId: null, errors: 0 };
  try {
    const cap = config.alerts.maxFindingsPerDigest;
    const [toEmail, totalUnalerted, toNotify] = await Promise.all([
      ReconciliationFinding.find({ ...unresolvedAlerted, alertedAt: null }).sort(ORDER).limit(cap).select(FIELDS).lean<FindingRow[]>(),
      ReconciliationFinding.countDocuments({ ...unresolvedAlerted, alertedAt: null }),
      ReconciliationFinding.find({ ...unresolvedAlerted, notifiedAt: null }).sort(ORDER).limit(cap).select(FIELDS).lean<FindingRow[]>(),
    ]);
    if (toEmail.length === 0 && toNotify.length === 0) return stats;

    const recipients = alertRecipients();
    const counts = countBySeverity(toEmail);
    stats.deferred = Math.max(0, totalUnalerted - toEmail.length);
    const digest = await AlertDigest.create({
      runAt: now,
      findingIds: toEmail.map((f) => f._id),
      notifiedFindingIds: toNotify.map((f) => f._id),
      counts,
      deferred: stats.deferred,
      recipients,
      mode: mailer.mode,
      emailStatus: ALERT_EMAIL_STATUS.NONE,
    });
    stats.digestId = String(digest._id);

    // ---------------------------------------------------------------- email (one digest)
    let emailStatus: TAlertEmailStatus = ALERT_EMAIL_STATUS.NONE;
    if (toEmail.length > 0) {
      const ids = toEmail.map((f) => f._id);
      const email = buildDigestEmail(toEmail.map((f) => toDigestLine(f)), counts, stats.deferred, recipients, now);
      try {
        await mailer.send(email);
        emailStatus = mailer.mode === 'smtp' ? ALERT_EMAIL_STATUS.SENT : ALERT_EMAIL_STATUS.LOGGED;
        const r = await ReconciliationFinding.updateMany(
          { _id: { $in: ids }, alertedAt: null },
          { $set: { alertedAt: now, alertDigestId: digest._id, lastAlertError: null }, $inc: { alertAttempts: 1 } },
        );
        stats.emailed = r.modifiedCount;
        await AlertDigest.updateOne({ _id: digest._id }, { $set: { emailStatus, subject: email.subject } });
      } catch (err) {
        emailStatus = ALERT_EMAIL_STATUS.FAILED;
        stats.errors += 1;
        const message = String((err as Error)?.message ?? err).slice(0, 500);
        logger.error({ err, digestId: String(digest._id), findings: ids.length }, 'alert email failed; findings stay unalerted for the next run');
        await ReconciliationFinding.updateMany(
          { _id: { $in: ids }, alertedAt: null },
          { $set: { lastAlertError: message }, $inc: { alertAttempts: 1 } },
        );
        await AlertDigest.updateOne({ _id: digest._id }, { $set: { emailStatus, emailError: message, subject: email.subject } });
      }
    }
    stats.emailStatus = emailStatus;

    // ---------------------------------------------------------------- in-app (once per finding)
    if (toNotify.length > 0) {
      try {
        const admins = await User.find({ role: USER_ROLE.ADMIN, status: USER_STATUS.ACTIVE }).select('_id').lean();
        const notifyCounts = countBySeverity(toNotify);
        const lines = toNotify.slice(0, 20).map((f) => toDigestLine(f));
        await outboxService.addEvents(
          undefined,
          admins.map((a) => ({
            type: OUTBOX_EVENT_TYPE.ALERT_DIGEST_ADMIN_NOTICE,
            dedupeKey: `alert-digest:${String(digest._id)}:${String(a._id)}`,
            payload: {
              userId: String(a._id),
              digestId: String(digest._id),
              counts: notifyCounts,
              emailStatus,
              findings: lines.map((l) => ({ findingId: l.findingId, severity: l.severity, type: l.type, paymentId: l.paymentId })),
              more: Math.max(0, toNotify.length - lines.length),
            },
          })),
        );
        const r = await ReconciliationFinding.updateMany(
          { _id: { $in: toNotify.map((f) => f._id) }, notifiedAt: null },
          { $set: { notifiedAt: now } },
        );
        stats.notified = r.modifiedCount;
      } catch (err) {
        stats.errors += 1;
        logger.error({ err, digestId: String(digest._id) }, 'alert in-app notification failed; retried next run');
      }
    }
  } catch (err) {
    stats.errors += 1;
    logger.error({ err }, 'alert run failed');
  }
  return stats;
};

export const alertService = { runAlerts, buildDigestEmail, toDigestLine };
