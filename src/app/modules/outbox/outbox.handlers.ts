// Delivery of outbox events. Runs in the WORKER process, outside any transaction.
//
// Channels today: the in-app Notification row (respecting the user's per-type setting).
// Real-time socket pushes live in the API process and push (FCM) / email are not built yet;
// when they are, they are added here and the refund transaction does not change.
import { Types } from 'mongoose';
import { Notification } from '../notification/notification.model';
import { NOTIFICATION_TYPE } from '../notification/notification.constants';
import { NotificationSetting } from '../notificationSetting/notificationSetting.model';
import { OUTBOX_EVENT_TYPE } from './outbox.model';
import { DeviceToken } from '../deviceToken/deviceToken.model';
import { trySendPush } from '../../../shared/fcm';
import { OutboxHandlers } from './outbox.service';

/** Display only: integer paise to "₹1,234.50". Money is never stored or computed this way. */
export const formatRupees = (paise: number): string =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const deliverInApp = async (input: {
  eventId: unknown;
  userId: string;
  type?: (typeof NOTIFICATION_TYPE)[keyof typeof NOTIFICATION_TYPE];
  title: string;
  body: string;
  data: Record<string, unknown>;
}): Promise<boolean> => {
  const eventId = String(input.eventId);
  // Idempotent: at-least-once delivery must not create two notifications.
  if (await Notification.exists({ userId: input.userId, 'data.outboxEventId': eventId })) return false;

  const prefs = await NotificationSetting.findOne({ userId: input.userId }).lean();
  const type = input.type ?? NOTIFICATION_TYPE.PAYMENT;
  if (prefs && (prefs as Record<string, unknown>)[type] === false) return false;

  await Notification.create({
    userId: new Types.ObjectId(input.userId),
    type,
    title: input.title,
    body: input.body,
    data: { ...input.data, outboxEventId: eventId },
  });
  return true;
};

/** Best-effort FCM data message to every device of the user. Only called when a notice was newly created. */
const pushToUser = async (userId: string, data: Record<string, string>) => {
  const tokens = (await DeviceToken.find({ userId }).select('token').lean()).map((t) => t.token);
  await trySendPush(tokens, data);
};

export const outboxHandlers: OutboxHandlers = {
  [OUTBOX_EVENT_TYPE.PRESCRIPTION_REMINDER]: async (event) => {
    const p = event.payload as { userId: string; callId: string; deadlineAt: string };
    const created = await deliverInApp({
      eventId: event._id,
      userId: p.userId,
      type: NOTIFICATION_TYPE.PRESCRIPTION,
      title: 'Prescription due',
      body: 'Please submit the prescription for your recent consultation. If it is not submitted in time the patient is refunded and the earning is forfeited.',
      data: { kind: 'prescription_reminder', callId: p.callId, deadlineAt: p.deadlineAt },
    });
    if (created) await pushToUser(p.userId, { type: 'prescription_reminder', callId: p.callId, deadlineAt: p.deadlineAt });
  },

  [OUTBOX_EVENT_TYPE.WITHDRAWAL_DECIDED_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; requestId: string; status: 'paid' | 'rejected'; amountPaise: number; referenceNo: string | null; reason: string | null;
    };
    const created = await deliverInApp({
      eventId: event._id,
      userId: p.userId,
      type: NOTIFICATION_TYPE.WITHDRAWAL,
      title: p.status === 'paid' ? 'Withdrawal paid' : 'Withdrawal rejected',
      body:
        p.status === 'paid'
          ? `${formatRupees(p.amountPaise)} has been paid to you. Reference: ${p.referenceNo}.`
          : `Your withdrawal of ${formatRupees(p.amountPaise)} was rejected: ${p.reason}. The money is back in your available balance.`,
      data: { kind: 'withdrawal_decided', requestId: p.requestId, status: p.status, amountPaise: p.amountPaise, referenceNo: p.referenceNo },
    });
    if (created) await pushToUser(p.userId, { type: 'withdrawal_decided', requestId: p.requestId, status: p.status });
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
    const created = await deliverInApp({
      eventId: event._id,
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
    });
    if (created) {
      await pushToUser(p.userId, {
        type: 'verification_decided',
        verificationId: p.verificationId,
        status: p.status,
      });
    }
  },

  [OUTBOX_EVENT_TYPE.REFUND_PATIENT_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; callId: string; amountPaise: number; status: string; reference: string; refundEntryId: string;
    };
    await deliverInApp({
      eventId: event._id,
      userId: p.userId,
      title: 'Refund processed',
      body: `${formatRupees(p.amountPaise)} has been refunded to your wallet for a call. Status: ${p.status}.`,
      data: {
        kind: 'refund', callId: p.callId, amountPaise: p.amountPaise, status: p.status,
        reference: p.reference, refundEntryId: p.refundEntryId,
      },
    });
  },

  [OUTBOX_EVENT_TYPE.REFUND_DOCTOR_NOTICE]: async (event) => {
    const p = event.payload as {
      userId: string; callId: string; earningId: string | null; action: string;
      earningNetPaise: number; reversedPaise: number; recoveredNowPaise: number;
      newRecoveryPaise: number; totalOutstandingRecoveryPaise: number;
    };
    const lines = [
      p.action === 'forfeited'
        ? `A refunded call's earning of ${formatRupees(p.earningNetPaise)} was cancelled before it was released.`
        : p.reversedPaise > 0
          ? `A call was refunded and ${formatRupees(p.reversedPaise)} of your earning was reversed.`
          : 'A call was refunded. No earning was affected.',
    ];
    if (p.recoveredNowPaise > 0) lines.push(`${formatRupees(p.recoveredNowPaise)} was taken from unpaid earnings.`);
    if (p.newRecoveryPaise > 0) lines.push(`${formatRupees(p.newRecoveryPaise)} was already paid out and will be recovered from your future withdrawals.`);
    if (p.totalOutstandingRecoveryPaise > 0) lines.push(`Total outstanding recovery: ${formatRupees(p.totalOutstandingRecoveryPaise)}.`);
    await deliverInApp({
      eventId: event._id,
      userId: p.userId,
      title: 'A call was refunded',
      body: lines.join(' '),
      data: { kind: 'refund_earning', ...p },
    });
  },
};
