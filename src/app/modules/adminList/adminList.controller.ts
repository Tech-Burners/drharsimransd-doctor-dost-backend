import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { adminListService } from './adminList.service';
import { adminListBodies } from './adminList.validation';

// validateRequest checks the query but does not replace it, so each handler takes the parsed
// (typed, defaulted, coerced) query from the same schema.
const doctors = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await adminListService.listDoctors(adminListBodies.doctorsQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Doctors retrieved successfully', data: rows, meta });
});

const patients = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await adminListService.listPatients(adminListBodies.patientsQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Patients retrieved successfully', data: rows, meta });
});

const calls = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await adminListService.listCalls(adminListBodies.callsQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Calls retrieved successfully', data: rows, meta });
});

const transactions = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await adminListService.listTransactions(adminListBodies.transactionsQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Transactions retrieved successfully', data: rows, meta });
});

const paymentOrders = catchAsync(async (req: Request, res: Response) => {
  const { rows, meta } = await adminListService.listPaymentOrders(adminListBodies.paymentOrdersQuery.parse(req.query));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Payment orders retrieved successfully', data: rows, meta });
});

export const adminListController = { doctors, patients, calls, transactions, paymentOrders };
