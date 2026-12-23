import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse, { toEnvelope } from '../../utils/sendResponse';
import type { IdempotencyLocals, IdempotencyRecovery } from '../../middleware/requireIdempotency';
import { doctorService } from './doctor.service';
import { retainerService } from './retainer.service';
import { suspensionService } from './suspension.service';
import { identityService } from './identity.service';
import { doctorVerificationService } from '../doctorVerification/doctorVerification.service';

const actorOf = (req: Request) => ({
  userId: req.user.userId as string,
  role: req.user.role as string,
});

const getMe = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.getMe(actorOf(req));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctor profile', data });
});

// Always 403 (rates are proposed with POST /doctor/rate-requests); the service says why.
const updateRates = catchAsync(async (req: Request) => {
  await doctorService.updateRates(actorOf(req));
});

const updateProfile = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.updateProfile(actorOf(req), req.body);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Profile updated successfully',
    data,
  });
});

const setAvailability = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.setAvailability(actorOf(req), { isOnline: req.body.isOnline });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.isOnline ? 'You are now online' : 'You are now offline',
    data,
  });
});

const listPublic = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await doctorService.listPublic({
    search: (req.query.search as string | undefined)?.trim() || undefined,
    specialty: req.query.specialty as string | undefined,
    online: req.query.online as 'true' | 'false' | undefined,
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  }, req.user ? { userId: req.user.userId, role: req.user.role } : undefined);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Doctors retrieved successfully',
    data: rows,
    meta,
  });
});

const getPublicById = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.getPublicById(
    req.params.id,
    req.user ? { userId: req.user.userId, role: req.user.role } : undefined,
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Doctor retrieved successfully',
    data,
  });
});

const getMonthlyEarnings = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.getMonthlyEarnings(
    { userId: req.user.userId, role: req.user.role },
    Number(req.query.months) || 12,
  );
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Monthly earnings', data });
});

const updatePayoutMode = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.updatePayoutMode(actorOf(req), req.params.id, req.body.payoutMode);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.changed ? 'Payout mode updated successfully' : 'Payout mode unchanged',
    data: { id: data.id, payoutMode: data.payoutMode },
  });
});

const updateReviewsVisibility = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.updateReviewsVisibility(actorOf(req), req.params.id, req.body.reviewsPublic);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.changed ? 'Review visibility updated successfully' : 'Review visibility unchanged',
    data: { id: data.id, reviewsPublic: data.reviewsPublic, ratingCount: data.ratingCount },
  });
});

const listRetainerUsage = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await retainerService.listUsage({
    payoutMode: (req.query.payoutMode as 'retainer' | 'commission' | 'all') ?? 'retainer',
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Usage retrieved successfully', data: rows, meta });
});

const adminUpdateRates = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.adminUpdateRates(actorOf(req), req.params.id, {
    consultationRateDayPaise: req.body.consultationRateDayPaise,
    consultationRateNightPaise: req.body.consultationRateNightPaise,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: data.changed ? 'Rates updated successfully' : 'Rates unchanged',
    data,
  });
});

const settleRetainerPeriod = catchAsync(async (req: Request, res: Response) => {
  const data = await retainerService.settlePeriod(
    actorOf(req),
    req.params.id,
    {
      amountPaidPaise: req.body.amountPaidPaise,
      paidAt: new Date(req.body.paidAt),
      note: req.body.note ?? null,
      ...(req.body.periodStartedAt !== undefined && { periodStartedAt: new Date(req.body.periodStartedAt) }),
    },
    undefined,
    res.locals.idempotency as IdempotencyLocals | undefined,
  );
  sendResponse(res, { statusCode: httpStatus.CREATED, success: true, message: 'Retainer period settled', data });
});

/** requireIdempotency recover: the period already settled under this key, as its 201. */
const recoverSettleByKey: IdempotencyRecovery = async (req, key, requestHash) => {
  const found = await retainerService.replayByKey(req.params.id, { key, requestHash });
  if (found === null || found === 'mismatch') return found;
  return { statusCode: httpStatus.CREATED, body: toEnvelope({ success: true, message: 'Retainer period settled', data: found }) };
};

const listRetainerPeriods = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await retainerService.listPeriods(req.params.id, {
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 20,
  });
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Retainer periods retrieved successfully', data: rows, meta });
});

const getRetainerUsage = catchAsync(async (req: Request, res: Response) => {
  const data = await retainerService.getUsage(req.params.id);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Usage retrieved successfully', data });
});

const getForAdmin = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorService.getForAdmin(req.params.id);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctor retrieved successfully', data });
});

const suspend = catchAsync(async (req: Request, res: Response) => {
  const data = await suspensionService.suspend(actorOf(req), req.params.id, req.body.reason);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctor suspended', data });
});

const unsuspend = catchAsync(async (req: Request, res: Response) => {
  const data = await suspensionService.unsuspend(actorOf(req), req.params.id, req.body.note);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctor suspension lifted', data });
});

const updateIdentity = catchAsync(async (req: Request, res: Response) => {
  const data = await identityService.updateIdentity(actorOf(req), req.params.id, req.body);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctor identity updated', data });
});

const reopenVerification = catchAsync(async (req: Request, res: Response) => {
  const data = await doctorVerificationService.reopen(actorOf(req), req.params.id, req.body.reason);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Verification reopened', data });
});

export const doctorController = {
  updateIdentity,
  reopenVerification,
  getForAdmin,
  getMonthlyEarnings,
  suspend,
  unsuspend,
  getMe,
  updateRates,
  updateProfile,
  setAvailability,
  listPublic,
  getPublicById,
  updatePayoutMode,
  updateReviewsVisibility,
  listRetainerUsage,
  getRetainerUsage,
  adminUpdateRates,
  settleRetainerPeriod,
  recoverSettleByKey,
  listRetainerPeriods,
};
