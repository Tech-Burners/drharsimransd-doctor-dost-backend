import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { deviceTokenService } from './deviceToken.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const register = catchAsync(async (req: Request, res: Response) => {
  const data = await deviceTokenService.register(actorOf(req), {
    token: req.body.token,
    platform: req.body.platform,
    notificationsPermitted: req.body.notificationsPermitted,
    batteryOptimised: req.body.batteryOptimised,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Device token registered successfully',
    data,
  });
});

export const deviceTokenController = { register };
