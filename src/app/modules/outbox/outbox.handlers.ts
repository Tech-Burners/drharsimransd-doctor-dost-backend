// Delivery of outbox events. Runs in the WORKER process, outside any transaction.
//
// In-app + optional FCM go through notificationService.send so preference checks,
// idempotency (outboxEventId) and unregistered-token prune stay in one place.
// Refund notices remain in-app only (no pushData) — Phase 5 open channel item unchanged.
import { NOTIFICATION_TYPE } from '../notification/notification.constants';
import { notificationService } from '../notification/notification.service';
import { OUTBOX_EVENT_TYPE } from './outbox.model';
import { OutboxHandlers } from './outbox.service';

/** Display only: integer paise to "₹1,234.50". Money is never stored or computed this way. */
export const formatRupees = (paise: number): string =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const outboxHandlers: OutboxHandlers = {
  [OUTBOX_EVENT_TYPE.PRESCRIPTION_REMINDER]: async (event) => {
    const p = event.payload as { userId: string; callId: string; deadlineAt: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.PRESCRIPTION,
      title: 'Prescription due',
      body: 'Please submit the prescription for your recent consultation. If it is not submitted in time the patient is refunded and the earning is forfeited.',
      data: { kind: 'prescription_reminder', callId: p.callId, deadlineAt: p.deadlineAt },
      outboxEventId: String(event._id),
      pushData: { type: 'prescription_reminder', callId: p.callId, deadlineAt: p.deadlineAt },
    });
  },

  [OUTBOX_EVENT_TYPE.WITHDRAWAL_DECIDED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; requestId: string; status: 'paid' | 'rejected'; amountPaise: number; referenceNo: string | null; reason: string | null;
    };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.WITHDRAWAL,
      title: p.status === 'paid' ? 'Withdrawal paid' : 'Withdrawal rejected',
      body:
        p.status === 'paid'
          ? `${formatRupees(p.amountPaise)} has been paid to you. Reference: ${p.referenceNo}.`
          : `Your withdrawal of ${formatRupees(p.amountPaise)} was rejected: ${p.reason}. The money is back in your available balance.`,
      data: {
        kind: 'withdrawal_decided',
        requestId: p.requestId,
        status: p.status,
        amountPaise: p.amountPaise,
        referenceNo: p.referenceNo,
      },
      outboxEventId: String(event._id),
      pushData: { type: 'withdrawal_decided', requestId: p.requestId, status: p.status },
    });
  },

  [OUTBOX_EVENT_TYPE.VERIFICATION_DECIDED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string;
      verificationId: string;
      status: 'approved' | 'rejected';
      rejectionReason: string | null;
      rejectionNote: string | null;
      resubmissionAllowed: boolean | null;
    };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.VERIFICATION,
      title: p.status === 'approved' ? 'Verification approved' : 'Verification rejected',
      body:
        p.status === 'approved'
          ? 'Your doctor verification was approved. You can complete your profile and go online when ready.'
          : `Your doctor verification was rejected${p.rejectionReason ? ` (${p.rejectionReason})` : ''}${
              p.rejectionNote ? `: ${p.rejectionNote}` : '.'
            }${p.resubmissionAllowed === false ? ' Resubmission is not allowed.' : ' You may submit again if allowed.'}`,
      data: {
        kind: 'verification_decided',
        verificationId: p.verificationId,
        status: p.status,
        rejectionReason: p.rejectionReason,
        resubmissionAllowed: p.resubmissionAllowed,
      },
      outboxEventId: String(event._id),
      pushData: {
        type: 'verification_decided',
        verificationId: p.verificationId,
        status: p.status,
      },
    });
  },

  [OUTBOX_EVENT_TYPE.RETAINER_THRESHOLD_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; doctorId: string; doctorName: string; callMinutes: number; onlineHours: number;
      thresholds: { callMinutes: number; onlineHours: number };
      crossed: { callMinutes: boolean; onlineHours: boolean };
    };
    const reached = [
      p.crossed.callMinutes ? `${p.callMinutes} call minutes (threshold ${p.thresholds.callMinutes})` : null,
      p.crossed.onlineHours ? `${p.onlineHours} online hours (threshold ${p.thresholds.onlineHours})` : null,
    ].filter(Boolean).join(' and ');
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Retainer doctor reached a threshold',
      body: `${p.doctorName || 'A retainer doctor'} has reached ${reached}. Consider switching them to commission.`,
      data: { kind: 'retainer_threshold', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.RETAINER_INACTIVITY_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; doctorId: string; doctorName: string; inactiveDays: number; alertDays: number;
      lastOnlineAt: string | null;
    };
    const since = p.lastOnlineAt ? `${p.inactiveDays} days` : `${p.inactiveDays} days (never online)`;
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Retainer doctor inactive',
      body: `${p.doctorName || 'A retainer doctor'} has not been online for ${since}.`,
      data: { kind: 'retainer_inactivity', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.ALERT_DIGEST_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; digestId: string; counts: { critical: number; warning: number }; emailStatus: string;
      findings: Array<{ findingId: string; severity: string; type: string; paymentId: string | null }>; more: number;
    };
    const types = [...new Set(p.findings.map((f) => f.type))].slice(0, 5).join(', ');
    const emailNote = p.emailStatus === 'failed' ? ' The alert email failed and will be retried.' : '';
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: p.counts.critical > 0 ? 'Critical reconciliation findings' : 'Reconciliation warnings',
      body: `${p.counts.critical} critical, ${p.counts.warning} warning: ${types}.${emailNote}`,
      data: { kind: 'alert_digest', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.RATE_REQUEST_SUBMITTED_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; requestId: string; doctorId: string; doctorName: string;
      requested: { consultationRateDayPaise: number; consultationRateNightPaise: number };
      previous: { consultationRateDayPaise: number; consultationRateNightPaise: number } | null;
      replacedPending: boolean;
    };
    const now = `day ${formatRupees(p.requested.consultationRateDayPaise)}/min, night ${formatRupees(p.requested.consultationRateNightPaise)}/min`;
    const was = p.previous
      ? ` (currently day ${formatRupees(p.previous.consultationRateDayPaise)}/min, night ${formatRupees(p.previous.consultationRateNightPaise)}/min)`
      : ' (no rates yet)';
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'New rate request',
      body: `${p.doctorName || 'A doctor'} proposes ${now}${was}.${p.replacedPending ? ' It replaces their earlier pending request.' : ''}`,
      data: { kind: 'rate_request_submitted', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.VERIFICATION_SUBMITTED_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; verificationId: string; doctorId: string; doctorName: string; attemptNo: number };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.VERIFICATION,
      title: 'New verification to review',
      body: `${p.doctorName || 'A doctor'} submitted verification${p.attemptNo > 1 ? ` (attempt ${p.attemptNo})` : ''}.`,
      data: { kind: 'verification_submitted', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.WITHDRAWAL_REQUESTED_ADMIN_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; withdrawalId: string; doctorId: string; doctorName: string; amountPaise: number; method: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.WITHDRAWAL,
      title: 'New withdrawal request',
      body: `${p.doctorName || 'A doctor'} requested ${formatRupees(p.amountPaise)} by ${p.method === 'upi' ? 'UPI' : 'bank transfer'}.`,
      data: { kind: 'withdrawal_requested', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.RATE_REQUEST_DECIDED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; requestId: string; status: 'approved' | 'rejected';
      requested: { consultationRateDayPaise: number; consultationRateNightPaise: number };
      approved: { consultationRateDayPaise: number; consultationRateNightPaise: number } | null;
      edited: boolean; reason: string | null;
    };
    const fmt = (r: { consultationRateDayPaise: number; consultationRateNightPaise: number }) =>
      `day ${formatRupees(r.consultationRateDayPaise)}/min, night ${formatRupees(r.consultationRateNightPaise)}/min`;
    const body =
      p.status === 'approved' && p.approved
        ? p.edited
          ? `The admin approved your rates with changes: ${fmt(p.approved)} (you asked for ${fmt(p.requested)}). They apply to new calls.`
          : `Your rates were approved: ${fmt(p.approved)}. They apply to new calls.`
        : `Your rate request (${fmt(p.requested)}) was rejected: ${p.reason}. Your current rates stay.`;
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: p.status === 'approved' ? 'Rates approved' : 'Rate request rejected',
      body,
      data: { kind: 'rate_request_decided', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.DOCTOR_SUSPENDED_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; doctorId: string; reason: string; suspendedAt: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Account suspended',
      body: `Your doctor account has been suspended: ${p.reason}. You cannot go online or receive calls until it is lifted. You can still sign in, see your history and earnings, and submit pending prescriptions.`,
      data: { kind: 'doctor_suspended', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.DOCTOR_UNSUSPENDED_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; doctorId: string; note: string | null; unsuspendedAt: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Suspension lifted',
      body: `Your doctor account is active again. You can go online and receive calls.${p.note ? ` Note from the admin: ${p.note}` : ''}`,
      data: { kind: 'doctor_unsuspended', ...p },
      outboxEventId: String(event._id),
    });
  },

  // Patient: the doctor submitted the prescription. Only the call id; no medical content.
  [OUTBOX_EVENT_TYPE.PRESCRIPTION_SUBMITTED_PATIENT_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; callId: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.PRESCRIPTION,
      title: 'Prescription submitted',
      body: 'Your doctor has submitted the prescription for your consultation. Open the call to view it.',
      data: { kind: 'prescription_submitted', callId: p.callId },
      outboxEventId: String(event._id),
    });
  },

  // Doctor: a call rang out unanswered. Only the call id; no patient or medical details.
  [OUTBOX_EVENT_TYPE.CALL_MISSED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; callId: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.CALL,
      title: 'Missed call',
      body: 'You missed a consultation call.',
      data: { kind: 'call_missed', callId: p.callId },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.VERIFICATION_REOPENED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; doctorId: string; verificationId: string | null; reason: string; reopenedAt: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.VERIFICATION,
      title: 'Verification reopened',
      body: `An admin reopened your verification: ${p.reason}. You cannot go online until you submit it again and it is approved. Your earnings, withdrawals and pending prescriptions are not affected.`,
      data: {
        kind: 'verification_reopened',
        doctorId: p.doctorId,
        verificationId: p.verificationId,
        reason: p.reason,
        resubmissionAllowed: true,
        reopenedAt: p.reopenedAt,
      },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.DOCTOR_IDENTITY_CHANGED_NOTICE]: async (event) => {
    const p = event.payload as { userId: string; doctorId: string; fields: string[]; reason: string; changedAt: string };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.SYSTEM,
      title: 'Profile details updated',
      body: `An admin updated your verified details (${p.fields.join(', ')}): ${p.reason}. Prescriptions already submitted are not changed.`,
      data: { kind: 'doctor_identity_changed', ...p },
      outboxEventId: String(event._id),
    });
  },

  [OUTBOX_EVENT_TYPE.REFUND_PATIENT_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; callId: string; amountPaise: number; status: string; reference: string; refundEntryId: string;
    };
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.PAYMENT,
      title: 'Refund processed',
      body: `${formatRupees(p.amountPaise)} has been refunded to your wallet for a call. Status: ${p.status}.`,
      data: {
        kind: 'refund',
        callId: p.callId,
        amountPaise: p.amountPaise,
        status: p.status,
        reference: p.reference,
        refundEntryId: p.refundEntryId,
      },
      outboxEventId: String(event._id),
      // No pushData: refund FCM/email remains the open Phase 5 channel item.
    });
  },

  [OUTBOX_EVENT_TYPE.REFUND_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; callId: string; earningId: string | null; action: string;
      earningNetPaise: number; reversedPaise: number; recoveredNowPaise: number;
      newRecoveryPaise: number; totalOutstandingRecoveryPaise: number; clawbackReason?: string;
    };
    const lines = [
      p.clawbackReason
        ? `An admin reversed ${formatRupees(p.reversedPaise)} of your earning for a refunded call (reason: ${p.clawbackReason === 'fraud' ? 'fraud' : 'technical error'}).`
        : p.action === 'waived'
        ? `A call was refunded after the recovery period. Your earning of ${formatRupees(p.earningNetPaise)} is final and was not affected.`
        : p.action === 'forfeited'
        ? `A refunded call's earning of ${formatRupees(p.earningNetPaise)} was cancelled before it was released.`
        : p.reversedPaise > 0
          ? `A call was refunded and ${formatRupees(p.reversedPaise)} of your earning was reversed.`
          : 'A call was refunded. No earning was affected.',
    ];
    if (p.recoveredNowPaise > 0) lines.push(`${formatRupees(p.recoveredNowPaise)} was taken from unpaid earnings.`);
    if (p.newRecoveryPaise > 0) {
      lines.push(
        `${formatRupees(p.newRecoveryPaise)} was already paid out and will be recovered from your future withdrawals.`,
      );
    }
    if (p.totalOutstandingRecoveryPaise > 0) {
      lines.push(`Total outstanding recovery: ${formatRupees(p.totalOutstandingRecoveryPaise)}.`);
    }
    await notificationService.send({
      userId: p.userId,
      type: NOTIFICATION_TYPE.PAYMENT,
      title: 'A call was refunded',
      body: lines.join(' '),
      data: { kind: 'refund_earning', ...p },
      outboxEventId: String(event._id),
    });
  },
};
