// One-off, idempotent: replace the old doctor phone index (unique over every doctor phone,
// verified or not) with the one in user.model.ts (unique over VERIFIED doctor phones only;
// unverified numbers are time-limited claims, see auth/phoneClaim.service.ts).
// Run at API startup and by `npm run migrate:phone-index`. Safe with several instances: a
// concurrent drop or create is ignored.
import { User } from '../modules/user/user.model';
import { logger } from '../../shared/logger';

const OLD_INDEX = 'phone_1';

export const migrateUserPhoneIndex = async (): Promise<'migrated' | 'up-to-date'> => {
  const indexes = await User.collection.indexes().catch(() => []);
  const old = indexes.find((i) => i.name === OLD_INDEX);
  let migrated = false;
  if (old && !('phoneVerified' in ((old.partialFilterExpression as Record<string, unknown>) ?? {}))) {
    try {
      await User.collection.dropIndex(OLD_INDEX);
      migrated = true;
      logger.info('users: dropped the old unverified-inclusive phone index');
    } catch (err) {
      logger.warn({ err }, 'users: phone index drop skipped (already dropped?)');
    }
  }
  try {
    await User.createIndexes();
  } catch (err) {
    logger.error({ err }, 'users: creating indexes failed');
  }
  return migrated ? 'migrated' : 'up-to-date';
};
