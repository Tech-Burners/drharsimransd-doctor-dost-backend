import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { notificationSettingService } from './notificationSetting.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const get = catchAsync(async (req: Request, res: Response) => {
  const data = await notificationSettingService.getForActor(actorOf(req));
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Notification settings retrieved successfully',
    data,
  });
});

const update = catchAsync(async (req: Request, res: Response) => {
  const data = await notificationSettingService.updateForActor(actorOf(req), req.body);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Notification settings updated successfully',
    data,
  });
});

export const notificationSettingController = { get, update };
