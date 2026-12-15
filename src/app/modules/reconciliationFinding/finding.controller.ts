import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { findingService } from './finding.service';
import { findingBodies } from './finding.validation';

const list = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await findingService.listFindings(findingBodies.findingListQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Findings retrieved successfully', data: rows, meta });
});

const getOne = catchAsync(async (req: Request, res: Response) => {
  const data = await findingService.getFinding(req.params.id);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Finding retrieved successfully', data });
});

const digests = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await findingService.listDigests(findingBodies.digestListQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Alert digests retrieved successfully', data: rows, meta });
});

export const findingController = { list, getOne, digests };
