// In-app notification inbox + shared delivery (Phase 9 Task 9.1).
//
// send(): NotificationSetting check → persist Notification → optional best-effort FCM.
// Incoming-call wake-ups use pushToUserDevices directly and bypass NotificationSetting
// (BUILD_PLAN). Refund notices call send without pushData (in-app only; no new FCM policy).
//
// Token selection matches prior behaviour: every DeviceToken for the user (notificationsPermitted
// is recorded for the client Home-screen warning; BUILD_PLAN send says "every DeviceToken").
import httpStatus from 'http-status';
import { Types } from 'mongoose';
import AppError from '../../error/AppError';
import {
  isUnregisteredTokenError,
  trySendPushDetailed,
} from '../../../shared/fcm';
import { logger } from '../../../shared/logger';
import { DeviceToken } from '../deviceToken/deviceToken.model';
import { NotificationSetting } from '../notificationSetting/notificationSetting.model';
import { TNotificationType } from './notification.interface';
import { Notification } from './notification.model';

export type NotificationActor = { userId: string; role: string };

export type NotificationView = {
  id: string;
  type: TNotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt: Date | null;
  createdAt: Date | null;
};

export type SendNotificationInput = {
  userId: string;
  type: TNotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** When set, duplicate delivery is suppressed via data.outboxEventId. */
  outboxEventId?: string;
  /**
   * When provided, a high-priority FCM data message is attempted after a newly created
   * in-app row. Omit for in-app-only delivery (refund notices).
   */
  pushData?: Record<string, string>;
};

/** Strip internal delivery keys (outboxEventId) from the client-facing data bag. */
const publicData = (data: Record<string, unknown> | undefined): Record<string, unknown> => {
  if (!data || typeof data !== 'object') return {};
  const rest = { ...data };
  delete rest.outboxEventId;
  return rest;
};

const toView = (row: {
  _id: Types.ObjectId;
  type: TNotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  readAt?: Date | null;
  createdAt?: Date;
}): NotificationView => ({
  id: String(row._id),
  type: row.type,
  title: row.title,
  body: row.body,
  data: publicData(row.data),
  readAt: row.readAt ?? null,
  createdAt: row.createdAt ?? null,
});

/**
 * Delete DeviceToken rows whose FCM result is a permanent unregistered/invalid registration.
 * Never logs raw token values. Idempotent. Transient errors are ignored.
 */
const pruneUnregisteredTokens = async (
  tokens: string[],
  results: Array<{ success: boolean; errorCode?: string }>,
): Promise<number> => {
  const dead: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const r = results[i];
    if (r && !r.success && isUnregisteredTokenError(r.errorCode)) {
      dead.push(tokens[i]);
    }
  }
  if (dead.length === 0) return 0;
  const res = await DeviceToken.deleteMany({ token: { $in: dead } });
  if (res.deletedCount) {
    logger.info({ pruned: res.deletedCount }, 'pruned unregistered device tokens');
  }
  return res.deletedCount ?? 0;
};

/**
 * Best-effort FCM to every DeviceToken for the user, then prune definitively dead tokens.
 * Does not check NotificationSetting (callers that need the preference gate use send()).
 */
const pushToUserDevices = async (
  userId: string,
  data: Record<string, string>,
): Promise<{ successCount: number; pruned: number }> => {
  const rows = await DeviceToken.find({ userId }).select('token').lean();
  const tokens = rows.map((t) => t.token);
  // Always invoke the sender (including empty lists) so transport doubles observe the attempt;
  // FirebasePushSender no-ops on empty tokens.
  const result = await trySendPushDetailed(tokens, data);
  const pruned = await pruneUnregisteredTokens(tokens, result.results);
  return { successCount: result.successCount, pruned };
};

/**
 * Shared delivery: preference check → in-app row (idempotent via outboxEventId) → optional push.
 * Push failures never throw after a successful create (outbox stays successful).
 */
const send = async (
  input: SendNotificationInput,
): Promise<{ created: boolean; notificationId: string | null }> => {
  const userId = input.userId;
  const type = input.type;

  if (input.outboxEventId) {
    if (await Notification.exists({ userId, 'data.outboxEventId': input.outboxEventId })) {
      return { created: false, notificationId: null };
    }
  }

  const prefs = await NotificationSetting.findOne({ userId }).lean();
  if (prefs && (prefs as Record<string, unknown>)[type] === false) {
    return { created: false, notificationId: null };
  }

  const doc = await Notification.create({
    userId: new Types.ObjectId(userId),
    type,
    title: input.title,
    body: input.body,
    data: {
      ...input.data,
      ...(input.outboxEventId ? { outboxEventId: input.outboxEventId } : {}),
    },
  });

  if (input.pushData) {
    try {
      await pushToUserDevices(userId, input.pushData);
    } catch (err) {
      // create already committed; never fail the outbox handler on push
      logger.error({ err }, 'notification push after in-app create failed');
    }
  }

  return { created: true, notificationId: String(doc._id) };
};

/** The caller's unread total (userId + readAt index). Not affected by paging. */
const countUnread = (actor: NotificationActor): Promise<number> =>
  Notification.countDocuments({ userId: actor.userId, readAt: null });

const unreadCount = async (actor: NotificationActor) => ({ unreadCount: await countUnread(actor) });

const listForActor = async (
  actor: NotificationActor,
  query: { page: number; limit: number },
) => {
  const filter = { userId: actor.userId };
  const [total, unreadCount, rows] = await Promise.all([
    Notification.countDocuments(filter),
    countUnread(actor),
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .select('type title body data readAt createdAt')
      .lean(),
  ]);

  return {
    rows: rows.map(toView),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPage: Math.max(1, Math.ceil(total / query.limit)),
      unreadCount,
    },
  };
};

/**
 * Mark one notification read. Scoped to actor — other users' rows look absent (404).
 * Already-read is idempotent success.
 */
const markRead = async (actor: NotificationActor, notificationId: string) => {
  if (!Types.ObjectId.isValid(notificationId)) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Invalid notification id');
  }

  const now = new Date();
  const claimed = await Notification.findOneAndUpdate(
    { _id: notificationId, userId: actor.userId, readAt: null },
    { $set: { readAt: now } },
    { new: true },
  ).lean();

  if (claimed) {
    return { ...toView(claimed), alreadyRead: false as const };
  }

  const existing = await Notification.findOne({
    _id: notificationId,
    userId: actor.userId,
  }).lean();
  if (!existing) throw new AppError(httpStatus.NOT_FOUND, 'Notification not found');

  return { ...toView(existing), alreadyRead: true as const };
};

/** Mark every unread notification for the caller. Idempotent when none unread. */
const markAllRead = async (actor: NotificationActor) => {
  const now = new Date();
  const result = await Notification.updateMany(
    { userId: actor.userId, readAt: null },
    { $set: { readAt: now } },
  );
  return {
    updatedCount: result.modifiedCount,
  };
};

export const notificationService = {
  send,
  pushToUserDevices,
  pruneUnregisteredTokens,
  listForActor,
  unreadCount,
  markRead,
  markAllRead,
};
