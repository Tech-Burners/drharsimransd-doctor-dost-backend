import catchAsync from '../../utils/catchAsync';
import { otpService } from './otp.service';
import sendResponse from '../../utils/sendResponse';
import { Request, Response } from 'express';
import AppError from '../../error/AppError';
import httpStatus from 'http-status';

const resendOtp = catchAsync(async (req: Request, res: Response) => {
  let token = (req.headers?.authorization || req?.headers?.token) as string | undefined;

  if (token?.startsWith('Bearer ')) {
    token = token.slice(7);
  }

  if (!token) {
    throw new AppError(httpStatus.UNAUTHORIZED, 'Authorization token is missing');
  }

  const { purpose } = req.body;

  await otpService.resendOtpEmail({ token, purpose });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'OTP Resent successfully',
    data: {},
  });
});

export const otpController = {
  resendOtp,
};
