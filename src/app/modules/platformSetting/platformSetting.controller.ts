import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { platformSettingService } from './platformSetting.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const get = catchAsync(async (_req: Request, res: Response) => {
  const data = await platformSettingService.get();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Platform settings retrieved successfully',
    data,
  });
});

const update = catchAsync(async (req: Request, res: Response) => {
  const data = await platformSettingService.update(actorOf(req), req.body);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Platform settings updated successfully',
    data,
  });
});

const history = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await platformSettingService.listHistory({
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
    from: req.query.from ? new Date(String(req.query.from)) : undefined,
    to: req.query.to ? new Date(String(req.query.to)) : undefined,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Platform settings history retrieved successfully',
    data: rows,
    meta,
  });
});

export const platformSettingController = { get, update, history };
