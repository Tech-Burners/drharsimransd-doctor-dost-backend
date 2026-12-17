// The global API limit, in the shared Redis store (shared/rateLimit) so all API instances count
// together. One fixed window per subject:
//   signed-in request   per user id   (config.rate_limit.userMax, default 300 / 15 min)
//   anonymous request   per client IP (config.rate_limit.ipMax,   default 600 / 15 min: carrier NAT)
// The client IP is req.ip, which believes X-Forwarded-For only as far as the configured
// trust proxy (config.trust_proxy), so a direct client cannot spoof it.
//
// Not counted: provider webhooks (Razorpay and Agora must never be throttled: a dropped
// payment webhook is a missed credit), health checks for the load balancer, and the socket
// path (sockets run on their own port; heartbeats never reach Express).
//
// Fails OPEN: if Redis is down the request goes through and the failure is logged. This limit
// is abuse protection for the whole API; refusing every request during a Redis blip would be
// an outage. The per-endpoint limits that guard credentials (login, OTP) still fail closed.
import { RequestHandler } from 'express';
import httpStatus from 'http-status';
import config from '../config';
import AppError from '../error/AppError';
import { accessTokenSubject } from './auth';
import { hit } from '../../shared/rateLimit';
import { logger } from '../../shared/logger';

const EXEMPT_PREFIXES = ['/api/v1/webhooks', '/api/v1/health', '/socket.io'];

export const isRateLimitExempt = (path: string) =>
  EXEMPT_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));

export const globalRateLimit: RequestHandler = async (req, res, next) => {
  if (isRateLimitExempt(req.path)) return next();

  const { windowSeconds, userMax, ipMax } = config.rate_limit;
  const userId = accessTokenSubject(req);
  const [key, limit] = userId
    ? [`rl:global:user:${userId}`, userMax]
    : [`rl:global:ip:${req.ip ?? 'unknown'}`, ipMax];

  let result;
  try {
    result = await hit(key, limit, windowSeconds);
  } catch (err) {
    logger.warn({ err }, 'global rate limit skipped: store unavailable');
    return next();
  }

  res.setHeader('RateLimit-Limit', String(limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - result.count)));
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
    return next(new AppError(httpStatus.TOO_MANY_REQUESTS, 'Too many requests. Please try again in a few minutes.'));
  }
  return next();
};
