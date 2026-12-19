/* eslint-disable no-console -- a CLI script: printing to the terminal is its output */
// npm run dev:test-email -- you@example.com
// Checks the SMTP settings (login), then sends one test email, and prints the exact error if
// either fails. Development only. Needs no database.
import 'dotenv/config';
import config from '../app/config';
import { assertNotProduction } from './devGuard';
import { sendEmail, verifyEmailTransport } from '../app/utils/mailSender';

const SCRIPT = 'dev:test-email';
assertNotProduction(SCRIPT);
const to = process.argv[2];
if (!to || !to.includes('@')) {
  console.error(`usage: npm run ${SCRIPT} -- you@example.com`);
  process.exit(1);
}

(async () => {
  if (config.email.mode === 'log') {
    console.log('EMAIL_MODE=log: emails are written to the server log, not sent. Set EMAIL_MODE=smtp (or remove it) to test SMTP.');
    process.exit(0);
  }
  const { host, port, secure, user } = config.alerts.smtp;
  console.log(`SMTP ${host}:${port} secure=${secure} user=${user || '(not set)'}`);
  try {
    await verifyEmailTransport();
    console.log('login OK');
  } catch (err) {
    const e = err as { code?: string; response?: string; message?: string };
    console.error(`login FAILED: ${e.message ?? String(err)}${e.code ? ` [${e.code}]` : ''}`);
    if (e.response) console.error(`server said: ${e.response}`);
    console.error('Check SMTP_HOST / SMTP_PORT / SMTP_SECURE for your provider, and the user and (app) password.');
    process.exit(1);
  }
  const sent = await sendEmail(to, 'DoctorDost test email', '<p>Test email from DoctorDost. SMTP works.</p>');
  console.log(sent ? `sent to ${to}; check the inbox and the spam folder` : 'send FAILED: see the error above');
  process.exit(sent ? 0 : 1);
})();
