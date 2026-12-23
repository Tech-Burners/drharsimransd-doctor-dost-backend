import { createHash } from 'crypto';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import httpStatus from 'http-status';
import AppError from '../error/AppError';
import { ERROR_CODE } from '../error/errorCodes';
import catchAsync from '../utils/catchAsync';
import { logger } from '../../shared/logger';
import { IdempotencyKey } from '../modules/idempotencyKey/idempotencyKey.model';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const MAX_KEY_LENGTH = 255;

// Stable serialisation: object keys sorted, so {a,b} and {b,a} hash the same.
const canonicalise = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalise);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalise((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
};

export const hashRequest = (endpoint: string, body: unknown): string =>
  createHash('sha256')
    .update(endpoint)
    .update('\n')
    .update(JSON.stringify(canonicalise(body ?? {})))
    .digest('hex');

const endpointOf = (req: Request): string =>
  `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;

const subjectOf = (req: Request): string => {
  // The authenticated subject comes from the token, never from the body.
  const user = req.user as { userId?: string; _id?: string } | undefined;
  const id = user?.userId ?? user?._id;
  if (!id) {
    // Programming error: this middleware must sit after authentication.
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      'requireIdempotency must run after authentication',
    );
  }
  return String(id);
};

/** The durable outcome of an earlier run of a key, found by the route itself. */
export type IdempotencyRecovery = (
  req: Request,
  key: string,
  requestHash: string,
) => Promise<{ statusCode: number; body: unknown } | 'mismatch' | null>;

export interface IdempotencyOptions {
  /**
   * Looks up what an earlier run of this key committed (saved inside the route's own
   * transaction). Used when the IdempotencyKey record is gone (24 h TTL) or abandoned.
   */
  recover?: IdempotencyRecovery;
  /** With `recover`: an in-flight record older than this is treated as abandoned (a crash). */
  staleAfterMs?: number;
}

// An in-flight key older than this is a crashed request. withTransaction retries for up to 120 s
// and one attempt may run up to MongoDB's 60 s transaction lifetime, so a commit can land ~3 min
// after the start: 5 min clears that. Each route's unique index still holds if it is exceeded.
export const STALE_IDEMPOTENCY_KEY_MS = 5 * 60_000;

/** Set on res.locals for the handler, so it can store the key with its own record. */
export type IdempotencyLocals = { key: string; requestHash: string };

/**
 * Per-route idempotency for money-creating POSTs. Sits between validation and the
 * controller.
 *
 *  - missing Idempotency-Key                -> 400
 *  - same key, DIFFERENT request hash       -> 409 (a client bug; replaying the old
 *                                              response would hide it)
 *  - same key, same hash, completed         -> stored status and body, service untouched
 *  - same key, same hash, still in flight   -> 409
 *  - first use                              -> handler runs; a 2xx response is stored
 *                                              before it is sent, any other outcome
 *                                              releases the key so the client can retry
 *
 * With `recover` (withdrawals, prescription submit, retainer settle): when the record is missing, or in flight
 * for longer than `staleAfterMs` (the process died), the route's own record decides: found
 * with the same hash -> replayed; different hash -> 409 reused; none -> the stale record is
 * taken over by ONE conditional update, so of two simultaneous retries only one runs.
 *
 * Applied in Phases 5, 6 and 7 only.
 */
export const requireIdempotency = (opts: IdempotencyOptions = {}): RequestHandler =>
  catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const key = req.get(IDEMPOTENCY_HEADER);
    if (!key || !key.trim()) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Idempotency-Key header is required');
    }
    if (key.length > MAX_KEY_LENGTH) {
      throw new AppError(httpStatus.BAD_REQUEST, 'Idempotency-Key header is too long');
    }

    const userId = subjectOf(req);
    const endpoint = endpointOf(req);
    const requestHash = hashRequest(endpoint, req.body);

    const reused = () =>
      new AppError(
        httpStatus.CONFLICT,
        'Idempotency-Key was already used with a different request',
        '',
        undefined,
        ERROR_CODE.IDEMPOTENCY_KEY_REUSED,
      );
    const inProgress = () =>
      new AppError(
        httpStatus.CONFLICT,
        'A request with this Idempotency-Key is still being processed',
        '',
        undefined,
        ERROR_CODE.REQUEST_IN_PROGRESS,
      );

    /** The route's durable record of this key. true when a response was sent. */
    const recovered = async (): Promise<boolean> => {
      if (!opts.recover) return false;
      const found = await opts.recover(req, key, requestHash);
      if (found === null) return false;
      if (found === 'mismatch') throw reused();
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(found.statusCode).json(found.body);
      return true;
    };

    // createdAt of the record this request holds: only that one is released on failure.
    let lockedAt: Date | undefined;

    const replayOrReject = async (): Promise<boolean> => {
      const existing = await IdempotencyKey.findOne({ key, userId }).lean();
      if (!existing) return recovered(); // never used, or expired after 24 h
      if (existing.requestHash !== requestHash) throw reused();
      if (existing.statusCode === undefined || existing.statusCode === null) {
        const age = Date.now() - new Date(existing.createdAt).getTime();
        if (!opts.recover || !opts.staleAfterMs || age < opts.staleAfterMs) throw inProgress();
        if (await recovered()) return true;
        // Abandoned, and nothing was committed under it: take it over. Conditional on the
        // createdAt just read, so exactly one of several simultaneous retries wins.
        const now = new Date();
        const took = await IdempotencyKey.updateOne(
          { _id: existing._id, createdAt: existing.createdAt, statusCode: null },
          { $set: { createdAt: now } },
        );
        if (took.modifiedCount !== 1) throw inProgress();
        lockedAt = now;
        return false;
      }
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.statusCode).json(existing.responseBody);
      return true;
    };

    if (await replayOrReject()) return;

    if (!lockedAt) {
      const now = new Date();
      try {
        await IdempotencyKey.create({ key, userId, endpoint, requestHash, createdAt: now });
        lockedAt = now;
      } catch (err) {
        // A concurrent request with the same key won the race on the unique index.
        if ((err as { code?: number }).code === 11000) {
          if (await replayOrReject()) return;
          if (!lockedAt) throw inProgress();
        } else {
          throw err;
        }
      }
    }
    const heldSince = lockedAt;
    res.locals.idempotency = { key, requestHash } satisfies IdempotencyLocals;

    const originalJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      const status = res.statusCode;
      const settle =
        status >= 200 && status < 300
          ? IdempotencyKey.updateOne(
              { key, userId },
              {
                $set: {
                  statusCode: status,
                  responseBody: JSON.parse(JSON.stringify(body ?? null)),
                },
              },
            )
          : // only our own hold: a stale one may have been taken over meanwhile
            IdempotencyKey.deleteOne({ key, userId, createdAt: heldSince });

      settle
        .catch((err) => logger.error({ err, key, endpoint }, 'idempotency settle failed'))
        .finally(() => {
          originalJson(body);
        });
      return res;
    }) as Response['json'];

    next();
  });
