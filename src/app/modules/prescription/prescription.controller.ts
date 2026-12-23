import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse, { toEnvelope } from '../../utils/sendResponse';
import AppError from '../../error/AppError';
import { ERROR_CODE } from '../../error/errorCodes';
import type { IdempotencyLocals, IdempotencyRecovery } from '../../middleware/requireIdempotency';
import { prescriptionService } from './prescription.service';
import { prescriptionBodies } from './prescription.validation';

const actorOf = (req: Request) => ({ userId: req.user.userId as string, role: req.user.role as string });

const submit = catchAsync(async (req: Request, res: Response) => {
  // Re-parse to apply the trimming and defaults; extra keys (a doctor id, callEndedEarly, a snapshot) are dropped.
  const input = prescriptionBodies.submitBody.parse(req.body);
  const data = await prescriptionService.submit(actorOf(req), req.params.id, input, res.locals.idempotency as IdempotencyLocals | undefined);
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Prescription submitted', data });
});

/**
 * requireIdempotency recover: the call's prescription decides. Submitted under this key with the
 * same body -> that 201; submitted by another request -> 409 already_submitted; none -> null.
 */
const recoverByCall: IdempotencyRecovery = async (req, key, requestHash) => {
  const found = await prescriptionService.replayByCall(actorOf(req), req.params.id, { key, requestHash });
  if (found === null) return null;
  if (found === 'other') {
    throw new AppError(httpStatus.CONFLICT, 'A prescription was already submitted for this call', '', undefined, ERROR_CODE.ALREADY_SUBMITTED);
  }
  return { statusCode: httpStatus.CREATED, body: toEnvelope({ success: true, message: 'Prescription submitted', data: found }) };
};

const getOne = catchAsync(async (req: Request, res: Response) => {
  const data = await prescriptionService.getForParty(actorOf(req), req.params.callId);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Prescription fetched successfully', data });
});

const adminList = catchAsync(async (req: Request, res: Response) => {
  const q = prescriptionBodies.adminListQuery.parse(req.query);
  const { rows, meta } = await prescriptionService.listForAdmin(q);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Prescriptions', data: rows, meta });
});

const adminGetOne = catchAsync(async (req: Request, res: Response) => {
  const q = prescriptionBodies.adminGetQuery.parse(req.query);
  const data = await prescriptionService.getForAdmin(actorOf(req), req.params.callId, {
    reason: q.reason,
    note: q.note,
    ipAddress: req.ip ?? '',
    userAgent: req.get('user-agent') ?? '',
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Prescription fetched successfully', data });
});

export const prescriptionController = { submit, recoverByCall, getOne, adminList, adminGetOne };
