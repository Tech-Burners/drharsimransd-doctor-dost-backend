import { Router } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import validateRequest from '../../middleware/validateRequest';
import { USER_ROLE } from '../user/user.constants';
import { registerRoute } from '../../../shared/openapi';
import { adminListBodies, adminListValidation } from './adminList.validation';
import { adminListController } from './adminList.controller';

// Mounted at /admin. Admin only, read-only lists. authenticate -> requireRole -> validation.
export const adminListRoutes = Router();
const admin = [authenticate, requireRole(USER_ROLE.ADMIN)];

adminListRoutes.get('/doctors', ...admin, validateRequest(adminListValidation.doctorsSchema), adminListController.doctors);
adminListRoutes.get('/patients', ...admin, validateRequest(adminListValidation.patientsSchema), adminListController.patients);
adminListRoutes.get('/calls', ...admin, validateRequest(adminListValidation.callsSchema), adminListController.calls);
adminListRoutes.get('/transactions', ...admin, validateRequest(adminListValidation.transactionsSchema), adminListController.transactions);
adminListRoutes.get('/payment-orders', ...admin, validateRequest(adminListValidation.paymentOrdersSchema), adminListController.paymentOrders);

const bearer = [{ bearerAuth: [] }];
const common =
  'Paginated (page, limit <= 100), filtered by creation time (from, to: ISO dates, inclusive) and sorted by creation time (sort=newest|oldest, default newest). Pagination in meta';
const responses = {
  200: { description: 'Rows with pagination in meta' },
  400: { description: 'Invalid query (unknown key, bad enum, bad id, from after to)' },
  401: { description: 'Not authenticated' },
  403: { description: 'Not an admin' },
};

registerRoute({
  method: 'get',
  path: '/admin/doctors',
  tags: ['admin'],
  summary: `Admin only. Doctors with their account fields. Each row carries suspension (when, why, by whom) while the doctor is suspended. Filters: q (name, email or phone, case-insensitive), approvalStatus (suspended lists the suspended doctors), payoutMode, specialty, isOnline, phoneVerified, userStatus. Never returns bank details or PAN. ${common}`,
  security: bearer,
  request: { query: adminListBodies.doctorsQuery },
  responses,
});

registerRoute({
  method: 'get',
  path: '/admin/patients',
  tags: ['admin'],
  summary: `Admin only. Patients with walletBalancePaise (the wallet cache, display only). Filters: q (name, email or phone), status. ${common}`,
  security: bearer,
  request: { query: adminListBodies.patientsQuery },
  responses,
});

registerRoute({
  method: 'get',
  path: '/admin/calls',
  tags: ['admin'],
  summary: `Admin only. Calls with patient and doctor names, billing fields (integer paise) and prescription status. Filters: status, endReason, prescriptionStatus, patientId (user id), doctorId (doctor id), isUrgent, isFreeShortCall, payoutMode (the call's snapshot). ${common}`,
  security: bearer,
  request: { query: adminListBodies.callsQuery },
  responses,
});

registerRoute({
  method: 'get',
  path: '/admin/transactions',
  tags: ['admin'],
  summary: `Admin only. Wallet ledger entries (the authoritative money movements: topup, call_charge, refund, adjustment, withdrawal). Filters: type, direction, userId, referenceId (e.g. a call id). meta.totals gives creditPaise / debitPaise and counts for the whole filtered set. ${common}`,
  security: bearer,
  request: { query: adminListBodies.transactionsQuery },
  responses,
});

registerRoute({
  method: 'get',
  path: '/admin/payment-orders',
  tags: ['admin'],
  summary: `Admin only. Razorpay top-up orders (created, paid, failed, cancelled) with the ledger entry they credited. Filters: status, userId, razorpayOrderId, razorpayPaymentId (exact). ${common}`,
  security: bearer,
  request: { query: adminListBodies.paymentOrdersQuery },
  responses,
});
