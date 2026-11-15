import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { refundService } from './refund.service';

const refundCall = catchAsync(async (req: Request, res: Response) => {
  const data = await refundService.refundCall(
    { userId: req.user.userId },
    { callId: req.body.callId, reason: req.body.reason, note: req.body.note },
  );
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Refund recorded', data });
});

export const refundController = { refundCall };
