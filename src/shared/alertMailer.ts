// Alert email abstraction (Task 9.11). Business code calls getAlertMailer().send(email); it
// THROWS on failure, so the caller can leave findings unalerted and retry on the next run
// (unlike the legacy utils/mailSender, which swallows errors).
//
// Modes (config.alerts.mode, env ALERT_EMAIL_MODE):
//   smtp  sends through nodemailer with SMTP_* (or the legacy NODEMAILER_HOST_*) credentials
//   log   writes the digest to the log instead of sending; the default outside production
// Tests inject their own mailer with setAlertMailer().
import nodemailer from 'nodemailer';
import config from '../app/config';
import { logger } from './logger';

export interface AlertEmail {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

export interface AlertMailer {
  readonly mode: 'smtp' | 'log' | string;
  send(email: AlertEmail): Promise<void>;
}

export class AlertMailerNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AlertMailerNotConfiguredError';
  }
}

class LogAlertMailer implements AlertMailer {
  readonly mode = 'log';
  async send(email: AlertEmail): Promise<void> {
    logger.warn(
      { to: email.to, subject: email.subject, body: email.text },
      'alert email (log mode: not sent)',
    );
  }
}

class SmtpAlertMailer implements AlertMailer {
  readonly mode = 'smtp';
  async send(email: AlertEmail): Promise<void> {
    const { smtp, emailFrom } = config.alerts;
    if (!smtp.user || !smtp.pass) throw new AlertMailerNotConfiguredError('SMTP credentials are not configured');
    if (!emailFrom) throw new AlertMailerNotConfiguredError('ALERT_EMAIL_FROM is not configured');
    if (email.to.length === 0) throw new AlertMailerNotConfiguredError('ALERT_EMAIL_TO is not configured');
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
    });
    await transporter.sendMail({
      from: `"DoctorDost Alerts" <${emailFrom}>`,
      to: email.to.join(', '),
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  }
}

const createMailer = (): AlertMailer => (config.alerts.mode === 'smtp' ? new SmtpAlertMailer() : new LogAlertMailer());

let mailer: AlertMailer | null = null;

export const getAlertMailer = (): AlertMailer => (mailer ??= createMailer());

/** Tests: inject a mailer, or null to go back to the configured one. */
export const setAlertMailer = (m: AlertMailer | null): void => {
  mailer = m;
};

const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** The configured recipients (comma-separated env), invalid entries dropped. */
export const alertRecipients = (raw: string = config.alerts.emailTo): string[] =>
  raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => EMAIL_RE.test(s));
