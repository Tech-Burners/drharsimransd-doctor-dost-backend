import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { prescriptionService } from './prescription.service';
import { prescriptionBodies } from './prescription.validation';

const actorOf = (req: Request) => ({ userId: req.user.userId as string, role: req.user.role as string });

const submit = catchAsync(async (req: Request, res: Response) => {
  // Re-parse to apply the trimming and defaults; extra keys (a doctor id, callEndedEarly, a snapshot) are dropped.
  const input = prescriptionBodies.submitBody.parse(req.body);
  const data = await prescriptionService.submit(actorOf(req), req.params.id, input);
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Prescription submitted', data });
});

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

export const prescriptionController = { submit, getOne, adminList, adminGetOne };
