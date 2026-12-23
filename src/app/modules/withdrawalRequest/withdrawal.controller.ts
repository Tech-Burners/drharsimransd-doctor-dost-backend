import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse, { toEnvelope } from '../../utils/sendResponse';
import type { IdempotencyLocals, IdempotencyRecovery } from '../../middleware/requireIdempotency';
import { withdrawalService } from './withdrawal.service';
import { withdrawalBodies } from './withdrawal.validation';

const actorOf = (req: Request) => ({ userId: req.user.userId as string, role: req.user.role as string });

const earnings = catchAsync(async (req: Request, res: Response) => {
  const { meta, ...data } = await withdrawalService.earnings(actorOf(req), {
    status: req.query.status as string | undefined,
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 10,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Earnings fetched successfully', data, meta });
});

const mine = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await withdrawalService.mine(actorOf(req), withdrawalBodies.mineQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Withdrawals fetched successfully', data: rows, meta });
});

const request = catchAsync(async (req: Request, res: Response) => {
  const data = await withdrawalService.request(
    actorOf(req),
    { amountPaise: req.body.amountPaise, destinationType: req.body.destinationType },
    res.locals.idempotency as IdempotencyLocals | undefined,
  );
  // A retainer doctor gets a message (200), not an error.
  sendResponse(res, {
    statusCode: data.created ? httpStatus.CREATED : httpStatus.OK,
    success: true,
    message: data.created ? 'Withdrawal requested' : data.message,
    data,
  });
});

/** requireIdempotency recover: the request already made under this key, as its 201. */
const recoverByKey: IdempotencyRecovery = async (req, key, requestHash) => {
  const found = await withdrawalService.replayByKey(actorOf(req), { key, requestHash }, req.body.amountPaise);
  if (found === null || found === 'mismatch') return found;
  return { statusCode: httpStatus.CREATED, body: toEnvelope({ success: true, message: 'Withdrawal requested', data: found }) };
};

const list = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await withdrawalService.list(withdrawalBodies.adminListQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Withdrawals fetched successfully', data: rows, meta });
});

const decide = catchAsync(async (req: Request, res: Response) => {
  const data = await withdrawalService.decide({ userId: req.user.userId }, req.params.id, req.body);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: `Withdrawal ${data.status}`, data });
});

export const withdrawalController = { earnings, mine, request, recoverByKey, list, decide };
