import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { favouriteService } from './favourite.service';

const actorOf = (req: Request) => ({ userId: req.user.userId, role: req.user.role });

const add = catchAsync(async (req: Request, res: Response) => {
  const data = await favouriteService.add(actorOf(req), req.params.doctorId);
  sendResponse(res, {
    statusCode: data.added ? httpStatus.CREATED : httpStatus.OK,
    success: true,
    message: 'Added to favourites',
    data,
  });
});

const remove = catchAsync(async (req: Request, res: Response) => {
  const data = await favouriteService.remove(actorOf(req), req.params.doctorId);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Removed from favourites', data });
});

const list = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await favouriteService.list(actorOf(req), {
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Favourite doctors', data: rows, meta });
});

export const favouriteController = { add, remove, list };
