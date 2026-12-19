import { Router, Request, Response } from 'express';
import httpStatus from 'http-status';
import { z } from 'zod';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { adminStatsService } from './adminStats.service';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Use an IST date, yyyy-MM-dd' });
const earningsQueryObject = z.object({ from: day.optional(), to: day.optional() }).strict();
const earningsQuery = earningsQueryObject.refine((q) => !q.from || !q.to || q.from <= q.to, { message: 'from must not be after to', path: ['from'] });

const overview = catchAsync(async (_req: Request, res: Response) => {
  const data = await adminStatsService.overview();
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Overview', data });
});

const earnings = catchAsync(async (req: Request, res: Response) => {
  const data = await adminStatsService.earnings(earningsQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Earnings totals', data });
});

// Mounted at /admin/stats
export const adminStatsRoutes = Router();
adminStatsRoutes
  .get('/overview', authenticate, requireRole(USER_ROLE.ADMIN), overview)
  .get('/earnings', authenticate, requireRole(USER_ROLE.ADMIN), validateRequest(z.object({ query: earningsQuery })), earnings);

const bearer = [{ bearerAuth: [] }];
registerRoute({
  method: 'get',
  path: '/admin/stats/overview',
  tags: ['admin'],
  summary:
    'Admin only. Overview cards: doctors { total, byApprovalStatus, onlineNow }, patients { total }, verifications { pending, pendingOver48h }, callsToday { total, ended } (IST day, by call creation), and pending { verifications, withdrawals, rateRequests } for badges',
  security: bearer,
  responses: { 200: { description: 'Totals' }, 401: { description: 'Not authenticated' }, 403: { description: 'Not an admin' } },
});
registerRoute({
  method: 'get',
  path: '/admin/stats/earnings',
  tags: ['admin'],
  summary:
    'Admin only. Earnings cards for calls that ENDED (completed or ended for low balance) between from and to (IST days yyyy-MM-dd, inclusive; all time when omitted), from each call\'s final billing, split by the payout mode snapshotted at call start: grossRevenuePaise, commissionMode { calls, grossPaise, commissionPaise, doctorNetPaise (at call end; later refunds not deducted) }, retainerMode { calls, grossPaise }, platformSharePaise = commission + retainer gross (before refunds), refunds { count, totalPaise } (refund credits dated in the range, automatic and admin), withdrawalsPaid { count, totalPaise } (marked paid in the range). Integer paise',
  security: bearer,
  request: { query: earningsQueryObject },
  responses: { 200: { description: 'Totals' }, 400: { description: 'Invalid dates' }, 401: { description: 'Not authenticated' }, 403: { description: 'Not an admin' } },
});
