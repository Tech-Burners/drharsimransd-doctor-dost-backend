import catchAsync from '../../utils/catchAsync';
import { Request, Response } from 'express';
import { contactUsService } from './contactUs.service';
import sendResponse from '../../utils/sendResponse';
import httpStatus from 'http-status';

const contactUs = catchAsync(async (req: Request, res: Response) => {
  const result = await contactUsService.contactUs(req.body, {
    ip: req.ip || '',
    userId: req.user?.userId,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Message sent successfully',
    data: result,
  });
});

export const contactUsController = {
  contactUs,
};
