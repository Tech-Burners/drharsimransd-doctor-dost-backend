/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// Development helper: create an admin account, or make an existing user an admin.
//   npm run dev:make-admin -- admin@example.com [password]
// A new account gets the password given, or a random one that is printed once.
// An existing patient account is promoted (role admin); a doctor account is refused, since its
// doctor profile would be left behind. Refuses to run when NODE_ENV=production.
import { randomBytes } from 'crypto';
import { User } from '../app/modules/user/user.model';
import { USER_ROLE } from '../app/modules/user/user.constants';
import { PASSWORD_MAX, PASSWORD_MIN } from '../app/modules/auth/auth.constants';
import { argOrExit, assertNotProduction, runDevScript } from './devGuard';

const SCRIPT = 'dev:make-admin';
// Before any database connection: the production guard, then the arguments.
assertNotProduction(SCRIPT);
const email = argOrExit(SCRIPT, 'npm run dev:make-admin -- <email> [password]').trim().toLowerCase();
const given = process.argv.slice(2)[1];
if (given && (given.length < PASSWORD_MIN || given.length > PASSWORD_MAX)) {
  console.error(`${SCRIPT}: the password must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`);
  process.exit(1);
}

runDevScript(SCRIPT, async () => {
  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role === USER_ROLE.ADMIN) {
      console.log(`${email} is already an admin. Nothing changed.`);
      return;
    }
    if (existing.role === USER_ROLE.DOCTOR) {
      throw new Error(`${email} is a doctor account. Use another email for the admin.`);
    }
    existing.role = USER_ROLE.ADMIN;
    existing.status = 'active';
    existing.emailVerified = true;
    if (given) existing.password = given;
    // Old tokens carry the old role: make them sign in again.
    existing.tokenVersion = (existing.tokenVersion ?? 0) + 1;
    await existing.save();
    console.log(`${email}: promoted from patient to admin${given ? ', password set' : ', password unchanged'}. Sign in again.`);
    return;
  }

  const password = given ?? randomBytes(9).toString('base64url');
  await User.create({ name: 'Admin', email, password, role: USER_ROLE.ADMIN, emailVerified: true, status: 'active' });
  console.log(`${email}: admin created.${given ? '' : ` Password: ${password}`}`);
});
