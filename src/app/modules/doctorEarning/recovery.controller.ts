import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { recoveryService, WaivedFilter } from './recovery.service';
import { refundService } from '../refund/refund.service';
import { recoveryBodies } from './recovery.validation';

const listOpen = catchAsync(async (req: Request, res: Response) => {
  const q = recoveryBodies.listOpenQuery.parse(req.query);
  const { rows, meta } = await recoveryService.listOpen(q);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Open recoveries', data: rows, meta });
});

const listWaived = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await recoveryService.listWaived({
    status: (req.query.status as WaivedFilter) ?? 'clawable',
    doctorId: req.query.doctorId as string | undefined,
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Waived refunds', data: rows, meta });
});

const writeOff = catchAsync(async (req: Request, res: Response) => {
  const data = await recoveryService.writeOff(
    { userId: req.user.userId },
    { earningId: req.params.earningId, note: req.body.note },
  );
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Recovery written off', data });
});

const clawback = catchAsync(async (req: Request, res: Response) => {
  const data = await refundService.clawback(
    { userId: req.user.userId },
    { earningId: req.params.earningId, reason: req.body.reason, note: req.body.note },
  );
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Earning clawed back', data });
});

export const recoveryController = { listOpen, listWaived, writeOff, clawback };
