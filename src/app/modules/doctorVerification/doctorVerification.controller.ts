import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { doctorVerificationService } from './doctorVerification.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const submit = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorVerificationService.submit(actorOf(req));
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Verification submitted successfully',
    data,
  });
});

const listForAdmin = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await doctorVerificationService.listForAdmin({
    status: req.query.status as string | undefined,
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Verifications fetched successfully',
    data: rows,
    meta,
  });
});

const decide = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorVerificationService.decide(actorOf(req), req.params.id, req.body);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.status === 'approved' ? 'Verification approved' : 'Verification rejected',
    data,
  });
});

export const doctorVerificationController = { submit, listForAdmin, decide };
