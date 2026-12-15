// Admin lists (Phase 9): paginated, filterable doctors, patients, calls, wallet transactions and
// payment orders. Queries only: every list is read-only. Withdrawals keep their own list
// (GET /admin/withdrawals) with the same date and doctor filters.
import { z } from 'zod';
import { DOCTOR_APPROVAL_STATUS, DOCTOR_PAYOUT_MODE, DOCTOR_SPECIALTY } from '../doctor/doctor.constants';
import { USER_STATUS } from '../user/user.constants';
import { CALL_END_REASON, CALL_STATUS, PRESCRIPTION_STATUS } from '../call/call.constants';
import { WALLET_LEDGER_DIRECTION, WALLET_LEDGER_TYPE } from '../wallet/walletLedger.constants';
import { PAYMENT_ORDER_STATUS } from '../payment/paymentOrder.constants';

const enumOf = <T extends Record<string, string>>(o: T) =>
  z.enum(Object.values(o) as [T[keyof T], ...T[keyof T][]]);

export const objectId = z.string().regex(/^[a-f0-9]{24}$/i, { message: 'Invalid id' });
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const isoDate = z.coerce.date({ invalid_type_error: 'Invalid date' });

/** Common to every list: page, limit, a creation-time window and the sort direction. */
const base = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  from: isoDate.optional(),
  to: isoDate.optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
};
const window = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object({ ...base, ...shape })
    .strict()
    .refine((q) => !(q.from && q.to) || q.from.getTime() <= q.to.getTime(), {
      message: 'from must be before or equal to to',
      path: ['from'],
    });

/** Free-text search on name, email or phone (case-insensitive substring). */
const q = z.string().trim().min(1).max(100).optional();

export const doctorsQuery = window({
  q,
  approvalStatus: enumOf(DOCTOR_APPROVAL_STATUS).optional(),
  payoutMode: enumOf(DOCTOR_PAYOUT_MODE).optional(),
  specialty: enumOf(DOCTOR_SPECIALTY).optional(),
  isOnline: bool.optional(),
  phoneVerified: bool.optional(),
  userStatus: enumOf(USER_STATUS).optional(),
});

export const patientsQuery = window({
  q,
  status: enumOf(USER_STATUS).optional(),
});

export const callsQuery = window({
  status: enumOf(CALL_STATUS).optional(),
  endReason: enumOf(CALL_END_REASON).optional(),
  prescriptionStatus: enumOf(PRESCRIPTION_STATUS).optional(),
  patientId: objectId.optional(),
  doctorId: objectId.optional(),
  isUrgent: bool.optional(),
  isFreeShortCall: bool.optional(),
  payoutMode: enumOf(DOCTOR_PAYOUT_MODE).optional(),
});

export const transactionsQuery = window({
  type: enumOf(WALLET_LEDGER_TYPE).optional(),
  direction: enumOf(WALLET_LEDGER_DIRECTION).optional(),
  userId: objectId.optional(),
  referenceId: objectId.optional(),
});

export const paymentOrdersQuery = window({
  status: enumOf(PAYMENT_ORDER_STATUS).optional(),
  userId: objectId.optional(),
  razorpayOrderId: z.string().trim().min(1).max(100).optional(),
  razorpayPaymentId: z.string().trim().min(1).max(100).optional(),
});

export type DoctorsQuery = z.output<typeof doctorsQuery>;
export type PatientsQuery = z.output<typeof patientsQuery>;
export type CallsQuery = z.output<typeof callsQuery>;
export type TransactionsQuery = z.output<typeof transactionsQuery>;
export type PaymentOrdersQuery = z.output<typeof paymentOrdersQuery>;

export const adminListBodies = { doctorsQuery, patientsQuery, callsQuery, transactionsQuery, paymentOrdersQuery };

export const adminListValidation = {
  doctorsSchema: z.object({ query: doctorsQuery }),
  patientsSchema: z.object({ query: patientsQuery }),
  callsSchema: z.object({ query: callsQuery }),
  transactionsSchema: z.object({ query: transactionsQuery }),
  paymentOrdersSchema: z.object({ query: paymentOrdersQuery }),
};
