import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { notificationService } from './notification.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const list = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await notificationService.listForActor(actorOf(req), {
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Notifications retrieved successfully',
    data: rows,
    meta,
  });
});

const unreadCount = catchAsync(async (req: Request, res: Response) => {
  const data = await notificationService.unreadCount(actorOf(req));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Unread notification count', data });
});

const markRead = catchAsync(async (req: Request, res: Response) => {
  const data = await notificationService.markRead(actorOf(req), req.params.id);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.alreadyRead ? 'Notification already read' : 'Notification marked as read',
    data,
  });
});

const markAllRead = catchAsync(async (req: Request, res: Response) => {
  const data = await notificationService.markAllRead(actorOf(req));
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'All notifications marked as read',
    data,
  });
});

export const notificationController = { list, unreadCount, markRead, markAllRead };
