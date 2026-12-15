import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { rateRequestService } from './rateRequest.service';
import { TRateRequestStatus } from './rateRequest.constants';

const actorOf = (req: Request) => ({ userId: req.user.userId as string, role: req.user.role as string });
const pageOf = (req: Request) => ({ page: Number(req.query.page) || 1, limit: Number(req.query.limit) || 20 });

const submit = catchAsync(async (req: Request, res: Response) => {
  const data = await rateRequestService.submit(actorOf(req), {
    consultationRateDayPaise: req.body.consultationRateDayPaise,
    consultationRateNightPaise: req.body.consultationRateNightPaise,
  });
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: data.replacedRequestId
      ? 'Rate request submitted. It replaces your earlier pending request and takes effect once the admin approves it'
      : 'Rate request submitted. It takes effect once the admin approves it',
    data,
  });
});

const listOwn = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await rateRequestService.listOwn(actorOf(req), pageOf(req));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Rate requests retrieved successfully', data: rows, meta });
});

const adminList = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await rateRequestService.adminList({
    ...pageOf(req),
    status: req.query.status as TRateRequestStatus | undefined,
    doctorId: req.query.doctorId as string | undefined,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Rate requests retrieved successfully', data: rows, meta });
});

const approve = catchAsync(async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const edited =
    body.consultationRateDayPaise !== undefined
      ? { consultationRateDayPaise: body.consultationRateDayPaise, consultationRateNightPaise: body.consultationRateNightPaise }
      : undefined;
  const data = await rateRequestService.approve(actorOf(req), req.params.id, edited);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.edited ? 'Rate request approved with edited rates' : 'Rate request approved',
    data,
  });
});

const reject = catchAsync(async (req: Request, res: Response) => {
  const data = await rateRequestService.reject(actorOf(req), req.params.id, req.body.reason);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Rate request rejected', data });
});

export const rateRequestController = { submit, listOwn, adminList, approve, reject };
