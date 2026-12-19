import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { ratingService } from './rating.service';
import { ratingBodies } from './rating.validation';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const create = catchAsync(async (req: Request, res: Response) => {
  const data = await ratingService.create(actorOf(req), req.params.id, {
    stars: req.body.stars,
    comment: req.body.comment,
    anonymous: req.body.anonymous,
  });
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'Rating submitted successfully',
    data,
  });
});

const listPublicForDoctor = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await ratingService.listPublicForDoctor(req.params.id, {
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Ratings retrieved successfully',
    data: rows,
    meta,
  });
});

const listForDoctorSelf = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await ratingService.listForDoctorSelf(actorOf(req), {
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Reviews retrieved successfully',
    data: rows,
    meta,
  });
});

const listForAdmin = catchAsync(async (req: Request, res: Response) => {
  const q = ratingBodies.adminListQuery.parse(req.query);
  const { rows, meta } = await ratingService.listForAdmin(q);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Ratings fetched successfully',
    data: rows,
    meta,
  });
});

const hide = catchAsync(async (req: Request, res: Response) => {
  const data = await ratingService.hide(actorOf(req), req.params.id, {
    reason: req.body.reason,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.alreadyHidden ? 'Rating was already hidden' : 'Rating hidden successfully',
    data,
  });
});

export const ratingController = { create, listPublicForDoctor, listForDoctorSelf, listForAdmin, hide };
