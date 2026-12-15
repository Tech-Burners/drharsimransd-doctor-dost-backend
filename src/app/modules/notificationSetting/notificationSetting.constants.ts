import { NOTIFICATION_TYPE } from '../notification/notification.constants';
import { TNotificationType } from '../notification/notification.interface';

/** Every preference key on NotificationSetting (mirrors the schema). */
export const NOTIFICATION_SETTING_KEYS = Object.values(NOTIFICATION_TYPE) as TNotificationType[];

/** Schema / outbox default: missing document => all types enabled. */
export const defaultNotificationSettings = (): Record<TNotificationType, boolean> =>
  NOTIFICATION_SETTING_KEYS.reduce(
    (acc, key) => {
      acc[key] = true;
      return acc;
    },
    {} as Record<TNotificationType, boolean>,
  );
