// Account emails: OTP codes, password reset, contact form, chat notices.
//
// EMAIL_MODE (config.email.mode):
//   smtp (default)  sends through config.alerts.smtp: SMTP_HOST / SMTP_PORT / SMTP_SECURE, user and
//                   password from SMTP_USER / SMTP_PASS or NODEMAILER_HOST_EMAIL / NODEMAILER_HOST_PASS.
//                   The host defaults to GoDaddy (smtpout.secureserver.net:465). For Gmail set
//                   SMTP_HOST=smtp.gmail.com, SMTP_PORT=465, SMTP_SECURE=true and an app password.
//   log             development only (refused in production): the email, code included, goes to
//                   the server log instead of being sent.
//
// sendEmail never throws: callers answer the same whether or not the mail went out (an OTP
// response must not reveal whether an account exists). A failure is logged with its reason.
// `npm run dev:test-email -- you@example.com` checks the settings and prints the exact error.
import nodemailer, { Transporter } from 'nodemailer';
import config from '../config';
import { logger } from '../../shared/logger';

const smtp = () => config.alerts.smtp;
const fromAddress = () => config.nodemailer_host_email || smtp().user;

let transporter: Transporter | null = null;
const getTransporter = (): Transporter =>
  (transporter ??= nodemailer.createTransport({
    host: smtp().host,
    port: smtp().port,
    secure: smtp().secure,
    auth: { user: smtp().user, pass: smtp().pass },
  }));

/** The text of an HTML email, for the log mode. */
const textOf = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Why SMTP cannot be used, or null when it is configured. */
export const smtpProblem = (): string | null =>
  !smtp().user || !smtp().pass
    ? 'SMTP credentials are not set (NODEMAILER_HOST_EMAIL / NODEMAILER_HOST_PASS, or SMTP_USER / SMTP_PASS)'
    : null;

/** Connects and logs in to the SMTP server; throws the server's error. For the dev:test-email script. */
export const verifyEmailTransport = async (): Promise<{ host: string; port: number; user: string }> => {
  const problem = smtpProblem();
  if (problem) throw new Error(problem);
  await getTransporter().verify();
  return { host: smtp().host, port: smtp().port, user: smtp().user };
};

export const sendEmail = async (to: string, subject: string, html: string): Promise<boolean> => {
  if (config.email.mode === 'log') {
    logger.warn({ to, subject, text: textOf(html) }, 'email (EMAIL_MODE=log: not sent)');
    return true;
  }
  const problem = smtpProblem();
  if (problem) {
    logger.error({ to, subject }, `email not sent: ${problem}`);
    return false;
  }
  try {
    await getTransporter().sendMail({ from: `"DoctorDost" <${fromAddress()}>`, to, subject, text: textOf(html), html });
    logger.info({ to, subject }, 'email sent');
    return true;
  } catch (err) {
    const e = err as { code?: string; responseCode?: number; response?: string; message?: string };
    logger.error(
      { to, subject, host: smtp().host, port: smtp().port, user: smtp().user, code: e.code, responseCode: e.responseCode, response: e.response },
      `email not sent: ${e.message ?? String(err)}`,
    );
    return false;
  }
};

/** Tests: drop the cached transporter after changing the settings. */
export const resetEmailTransport = (): void => {
  transporter = null;
};
