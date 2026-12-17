import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { callPhotoService } from './callPhoto.service';

const actorOf = (req: Request) => ({ userId: req.user.userId as string, role: req.user.role as string });

const upload = catchAsync(async (req: Request, res: Response) => {
  const data = await callPhotoService.upload(actorOf(req), req.file);
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Photo uploaded', data });
});

const add = catchAsync(async (req: Request, res: Response) => {
  const data = await callPhotoService.addToCall(actorOf(req), req.params.id, req.body.photoIds);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Photos shared with the doctor', data });
});

const requestPhotos = catchAsync(async (req: Request, res: Response) => {
  const data = await callPhotoService.requestPhotos(actorOf(req), req.params.id, req.body.note);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'The patient has been asked for photos', data });
});

const list = catchAsync(async (req: Request, res: Response) => {
  const data = await callPhotoService.listForCall(actorOf(req), req.params.id, {
    reason: req.query.reason as string | undefined,
    note: req.query.note as string | undefined,
    ipAddress: req.ip ?? '',
    userAgent: req.get('user-agent') ?? '',
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Call photos fetched', data });
});

export const callPhotoController = { upload, add, requestPhotos, list };
