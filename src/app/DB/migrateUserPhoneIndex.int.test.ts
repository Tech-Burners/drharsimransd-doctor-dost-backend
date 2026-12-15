// The startup migration replaces the old doctor phone index (unverified phones included)
// with the verified-only one. Real replica set.
import { useTestDb } from '../../test/helpers/db';
import { User } from '../modules/user/user.model';
import { migrateUserPhoneIndex } from './migrateUserPhoneIndex';

describe('migrateUserPhoneIndex', () => {
  useTestDb();

  const names = async () => (await User.collection.indexes()).map((i) => i.name);

  it('drops the old index, creates the verified-only one, and is idempotent', async () => {
    await User.createIndexes();
    await User.collection.dropIndex('phone_1_verified_doctor');
    await User.collection.createIndex(
      { phone: 1 },
      { name: 'phone_1', unique: true, partialFilterExpression: { role: 'doctor', isDeleted: false, phone: { $gt: '' } } },
    );
    expect(await names()).toContain('phone_1');

    expect(await migrateUserPhoneIndex()).toBe('migrated');
    const after = await names();
    expect(after).not.toContain('phone_1');
    expect(after).toContain('phone_1_verified_doctor');

    expect(await migrateUserPhoneIndex()).toBe('up-to-date');

    // Two unverified doctors may now hold one number (a claim, not a lock); two verified may not.
    const base = { password: 'x'.repeat(12), role: 'doctor', phone: '+919811100011' };
    await User.create({ ...base, email: 'a@example.com' });
    await User.create({ ...base, email: 'b@example.com' });
    await User.create({ ...base, email: 'c@example.com', phoneVerified: true });
    await expect(User.create({ ...base, email: 'd@example.com', phoneVerified: true })).rejects.toMatchObject({ code: 11000 });
  });
});
