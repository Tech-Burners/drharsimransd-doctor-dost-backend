// Per-user notification type toggles. Ownership is always actor.userId.
// Missing document => schema defaults (all true), matching outbox deliverInApp.
// PUT is a partial upsert: only provided keys change; others keep prior or default values.
import { Types } from 'mongoose';
import { TNotificationType } from '../notification/notification.interface';
import {
  defaultNotificationSettings,
  NOTIFICATION_SETTING_KEYS,
} from './notificationSetting.constants';
import { NotificationSetting } from './notificationSetting.model';

export type NotificationSettingActor = { userId: string; role: string };

export type NotificationSettingView = {
  id: string | null;
} & Record<TNotificationType, boolean>;

const toView = (
  row: { _id: Types.ObjectId } & Partial<Record<TNotificationType, boolean>> | null,
): NotificationSettingView => {
  const defaults = defaultNotificationSettings();
  if (!row) {
    return { id: null, ...defaults };
  }
  const prefs = { ...defaults };
  for (const key of NOTIFICATION_SETTING_KEYS) {
    if (typeof row[key] === 'boolean') prefs[key] = row[key] as boolean;
  }
  return { id: String(row._id), ...prefs };
};

const isDuplicateKey = (err: unknown): boolean => (err as { code?: number })?.code === 11000;

const getForActor = async (actor: NotificationSettingActor): Promise<NotificationSettingView> => {
  const row = await NotificationSetting.findOne({ userId: actor.userId }).lean();
  return toView(row);
};

/**
 * Partial upsert for the authenticated user only.
 * Creates a document with schema defaults for omitted keys when none exists.
 */
const updateForActor = async (
  actor: NotificationSettingActor,
  patch: Partial<Record<TNotificationType, boolean>>,
): Promise<NotificationSettingView> => {
  const userId = new Types.ObjectId(actor.userId);
  const $set: Partial<Record<TNotificationType, boolean>> = {};
  for (const key of NOTIFICATION_SETTING_KEYS) {
    if (typeof patch[key] === 'boolean') $set[key] = patch[key];
  }

  try {
    const row = await NotificationSetting.findOneAndUpdate(
      { userId },
      { $set, $setOnInsert: { userId } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return toView(row);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    const row = await NotificationSetting.findOneAndUpdate({ userId }, { $set }, { new: true });
    if (!row) throw err;
    return toView(row);
  }
};

export const notificationSettingService = { getForActor, updateForActor };
