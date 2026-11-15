import pino from 'pino';
import config from '../app/config';
import { getContext } from './requestContext';

/**
 * Canonical application logger (pino).
 * All API, worker, socket, and service code should import from here.
 * Winston in `app/utils/logger.ts` exists only for the server home-page JSONL
 * (`errorLineLogger` → logs/app.log) — do not use it for new application logs.
 */
// Secrets never reach a log line.
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-razorpay-signature"]',
  'req.headers["agora-signature"]',
  'req.headers["agora-signature-v2"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.oldPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.pan',
  '*.bankAccountNumber',
  '*.secret',
  '*.apiKey',
  'password',
  'token',
  'otp',
];

export const logger = pino({
  level: config.log_level as string,
  base: { service: config.service_name },
  redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  // requestId and callId on every line, without passing a logger around.
  mixin() {
    const ctx = getContext();
    return ctx ? { requestId: ctx.requestId, ...(ctx.callId && { callId: ctx.callId }) } : {};
  },
  ...(config.NODE_ENV === 'development' && config.log_pretty
    ? { transport: { target: 'pino-pretty' } }
    : {}),
});
