import { Request, Response } from 'express';
import sendResponse from '../../utils/sendResponse';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import { settingsService } from './setting.service';

const getPrivacyPolicy = catchAsync(async (_req: Request, res: Response) => {
  const policy = await settingsService.getSettingsByKey({ key: 'privacyPolicy' });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Privacy policy retrieved successfully',
    data: policy || null,
  });
});

const getTermConditions = catchAsync(async (_req: Request, res: Response) => {
  const policy = await settingsService.getSettingsByKey({ key: 'termsAndConditions' });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Term and conditions retrieved successfully',
    data: policy || null,
  });
});

const getCookiesPolicy = catchAsync(async (_req: Request, res: Response) => {
  const policy = await settingsService.getSettingsByKey({ key: 'cookiesPolicy' });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Cookies policy retrieved successfully',
    data: policy || null,
  });
});

const getDynamicDocuments = catchAsync(async (req: Request, res: Response) => {
  const { key } = req.params as {
    key: 'privacyPolicy' | 'cookiesPolicy' | 'termsAndConditions';
  };

  const document = await settingsService.getSettingsByKey({ key });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `${key} retrieved successfully`,
    data: document || null,
  });
});

const updateSettingsByKey = catchAsync(async (req: Request, res: Response) => {
  const { key, content } = req.body;
  const updatedPolicy = await settingsService.updateSettingsByKey(key, content);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `${key}  updated successfully`,
    data: updatedPolicy,
  });
});

export const settingsController = {
  getPrivacyPolicy,
  getTermConditions,
  getCookiesPolicy,
  getDynamicDocuments,
  updateSettingsByKey,
};
