// Push notifications via firebase-admin (FCM). Behind an interface so tests never touch the
// network. Best effort by design: a failed push is logged and never fails the business
// operation, because the time-critical path (an incoming call) is also covered by the socket
// event and the 30 second ringing timeout.
//
// Per-token results expose Firebase error codes so callers can prune only definitively
// unregistered registration tokens. Transient errors are not treated as dead tokens.
//
// NOT VERIFIED against real FCM (no service account). Needs a real device test.
import config from '../app/config';
import { logger } from './logger';

/** Firebase Admin codes that mean the registration token must be removed from our store. */
export const FCM_UNREGISTERED_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

export type PushTokenResult = {
  success: boolean;
  /** Firebase messaging error code when success is false. Never includes the token value. */
  errorCode?: string;
};

export type PushSendResult = {
  successCount: number;
  /** Parallel to the input tokens array. */
  results: PushTokenResult[];
};

export interface PushSender {
  /** High priority DATA message (wakes a killed Android app). */
  sendData(tokens: string[], data: Record<string, string>): Promise<PushSendResult>;
}

export const isUnregisteredTokenError = (errorCode: string | undefined): boolean =>
  !!errorCode && FCM_UNREGISTERED_ERROR_CODES.has(errorCode);

class FirebasePushSender implements PushSender {
  private messaging: import('firebase-admin/messaging').Messaging | null = null;

  private async getMessaging() {
    if (this.messaging) return this.messaging;
    const b64 = config.firebase.serviceAccountBase64;
    if (!b64) throw new Error('FIREBASE_SERVICE_ACCOUNT_BASE64 is not set');
    const { initializeApp, cert, getApps } = await import('firebase-admin/app');
    const { getMessaging } = await import('firebase-admin/messaging');
    const credentials = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    const app =
      getApps()[0] ?? initializeApp({ credential: cert(credentials), projectId: config.firebase.projectId });
    this.messaging = getMessaging(app);
    return this.messaging;
  }

  async sendData(tokens: string[], data: Record<string, string>): Promise<PushSendResult> {
    if (tokens.length === 0) return { successCount: 0, results: [] };
    const messaging = await this.getMessaging();
    const res = await messaging.sendEachForMulticast({
      tokens,
      data,
      android: { priority: 'high' },
      apns: {
        headers: { 'apns-priority': '10', 'apns-push-type': 'background' },
        payload: { aps: { 'content-available': 1 } },
      },
    });
    const results: PushTokenResult[] = res.responses.map((r) => {
      if (r.success) return { success: true };
      const errorCode = r.error?.code;
      return { success: false, ...(errorCode ? { errorCode } : {}) };
    });
    return { successCount: res.successCount, results };
  }
}

let sender: PushSender | null = null;
export const getPushSender = (): PushSender => (sender ??= new FirebasePushSender());
/** Tests inject a sender. Pass null to restore the real one. */
export const setPushSender = (s: PushSender | null): void => {
  sender = s;
};

/**
 * Best-effort multicast. Returns detailed per-token results (empty on total failure).
 * Does not touch the database — callers prune using isUnregisteredTokenError.
 */
export const trySendPushDetailed = async (
  tokens: string[],
  data: Record<string, string>,
): Promise<PushSendResult> => {
  try {
    if (!sender && !config.firebase.serviceAccountBase64) {
      logger.warn('push skipped: FIREBASE_SERVICE_ACCOUNT_BASE64 is not set');
      return { successCount: 0, results: tokens.map(() => ({ success: false, errorCode: 'skipped_no_credentials' })) };
    }
    return await getPushSender().sendData(tokens, data);
  } catch (err) {
    logger.error({ err }, 'push notification failed');
    return { successCount: 0, results: tokens.map(() => ({ success: false, errorCode: 'send_failed' })) };
  }
};

/** Convenience: success count only (callers that do not prune). */
export const trySendPush = async (tokens: string[], data: Record<string, string>): Promise<number> =>
  (await trySendPushDetailed(tokens, data)).successCount;
