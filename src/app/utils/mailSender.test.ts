// The account mailer never throws, says why a mail was not sent, and has a development-only log mode.
import nodemailer from 'nodemailer';
import config, { parseEmailMode } from '../config';
import { logger } from '../../shared/logger';
import { resetEmailTransport, sendEmail, smtpProblem } from './mailSender';

jest.mock('nodemailer', () => ({ __esModule: true, default: { createTransport: jest.fn() } }));
const createTransport = nodemailer.createTransport as jest.Mock;

describe('mailSender', () => {
  const original = { mode: config.email.mode, smtp: { ...config.alerts.smtp }, from: config.nodemailer_host_email };
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  beforeEach(() => {
    resetEmailTransport();
    createTransport.mockReset();
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    error = jest.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    config.email.mode = 'smtp';
    Object.assign(config.alerts.smtp, { host: 'smtp.example.com', port: 465, secure: true, user: 'sender@example.com', pass: 'app-pass' });
    config.nodemailer_host_email = 'sender@example.com';
  });
  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    config.email.mode = original.mode;
    Object.assign(config.alerts.smtp, original.smtp);
    config.nodemailer_host_email = original.from;
  });

  it('smtp: sends with the configured host, port and login', async () => {
    const sendMail = jest.fn().mockResolvedValue({});
    createTransport.mockReturnValue({ sendMail });
    expect(await sendEmail('a@b.com', 'Code', '<p>Your code is <b>123456</b></p>')).toBe(true);
    expect(createTransport).toHaveBeenCalledWith({ host: 'smtp.example.com', port: 465, secure: true, auth: { user: 'sender@example.com', pass: 'app-pass' } });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@b.com', subject: 'Code', text: 'Your code is 123456' }));
  });

  it('smtp failure: logged with the reason, never thrown', async () => {
    createTransport.mockReturnValue({ sendMail: jest.fn().mockRejectedValue(Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 })) });
    expect(await sendEmail('a@b.com', 'Code', '<p>x</p>')).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'EAUTH', responseCode: 535, host: 'smtp.example.com' }), 'email not sent: Invalid login');
  });

  it('missing credentials: not attempted, logged', async () => {
    config.alerts.smtp.pass = '';
    expect(smtpProblem()).toMatch(/credentials/);
    expect(await sendEmail('a@b.com', 'Code', '<p>x</p>')).toBe(false);
    expect(createTransport).not.toHaveBeenCalled();
    expect(error.mock.calls[0][1]).toMatch(/SMTP credentials are not set/);
  });

  it('log mode: the email text (code included) goes to the log, nothing is sent', async () => {
    config.email.mode = 'log';
    expect(await sendEmail('a@b.com', 'Code', '<style>p{}</style><p>Your code is <b>654321</b></p>')).toBe(true);
    expect(createTransport).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith({ to: 'a@b.com', subject: 'Code', text: 'Your code is 654321' }, 'email (EMAIL_MODE=log: not sent)');
  });

  it('EMAIL_MODE: smtp by default, log refused in production', () => {
    expect(parseEmailMode(undefined, true)).toBe('smtp');
    expect(parseEmailMode('LOG', false)).toBe('log');
    expect(() => parseEmailMode('log', true)).toThrow(/production/);
    expect(() => parseEmailMode('ses', false)).toThrow(/EMAIL_MODE/);
  });
});
