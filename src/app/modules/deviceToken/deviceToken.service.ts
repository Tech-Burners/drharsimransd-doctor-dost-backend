// Device push-token registration. The FCM token string is the natural key (unique index).
// Ownership always comes from the authenticated actor: registering the same token under a
// new login reassigns it so one physical device cannot stay bound to two accounts. Call and
// outbox consumers keep finding by userId; they are not filtered on notificationsPermitted.
import { Types } from 'mongoose';
import { DeviceToken } from './deviceToken.model';
import { TDevicePlatform } from './deviceToken.interface';

export type DeviceTokenActor = { userId: string; role: string };

export type RegisterDeviceTokenInput = {
  token: string;
  platform: TDevicePlatform;
  notificationsPermitted: boolean;
  batteryOptimised: boolean;
};

/** Public view: never includes the raw FCM token. */
export type DeviceTokenView = {
  id: string;
  platform: TDevicePlatform;
  notificationsPermitted: boolean;
  batteryOptimised: boolean;
  lastSeenAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
};

const toView = (row: {
  _id: Types.ObjectId;
  platform: TDevicePlatform;
  notificationsPermitted: boolean;
  batteryOptimised: boolean;
  lastSeenAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}): DeviceTokenView => ({
  id: String(row._id),
  platform: row.platform,
  notificationsPermitted: row.notificationsPermitted,
  batteryOptimised: row.batteryOptimised,
  lastSeenAt: row.lastSeenAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const isDuplicateKey = (err: unknown): boolean => (err as { code?: number })?.code === 11000;

/**
 * Upsert by token. Always binds `userId` to `actor.userId` (reassignment on device login change).
 * Concurrent inserts of the same token hit the unique index; we retry as an update.
 * Does not delete rows when notificationsPermitted is false.
 */
const register = async (
  actor: DeviceTokenActor,
  input: RegisterDeviceTokenInput,
): Promise<DeviceTokenView> => {
  const userId = new Types.ObjectId(actor.userId);
  const now = new Date();
  const $set = {
    userId,
    platform: input.platform,
    notificationsPermitted: input.notificationsPermitted,
    batteryOptimised: input.batteryOptimised,
    lastSeenAt: now,
  };

  try {
    const row = await DeviceToken.findOneAndUpdate(
      { token: input.token },
      { $set, $setOnInsert: { token: input.token } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return toView(row!);
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    // Two clients raced the insert. Unique index kept one document; finish as an update.
    const row = await DeviceToken.findOneAndUpdate(
      { token: input.token },
      { $set },
      { new: true },
    );
    if (!row) throw err;
    return toView(row);
  }
};

export const deviceTokenService = { register };
