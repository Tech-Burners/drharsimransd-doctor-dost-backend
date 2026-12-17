import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { consentService } from './consent.service';

// The subject is the authenticated user, never the body.
const give = catchAsync(async (req: Request, res: Response) => {
  const result = await consentService.give(
    { userId: req.user.userId, role: req.user.role },
    { type: req.body.type, version: req.body.version, acceptedAt: req.body.acceptedAt },
    { ip: req.ip || '', userAgent: req.get('User-Agent') || '' },
  );
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Consent recorded', data: result });
});

const list = catchAsync(async (req: Request, res: Response) => {
  const result = await consentService.list({ userId: req.user.userId, role: req.user.role });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Consents', data: result });
});

export const consentController = { give, list };
