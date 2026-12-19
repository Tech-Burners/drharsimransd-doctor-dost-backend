import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { paymentService } from './payment.service';
import { devPaymentBodies } from './devPayment.validation';

const simulate = catchAsync(async (req: Request, res: Response) => {
  const { outcome } = devPaymentBodies.simulateBody.parse(req.body);
  const data = await paymentService.simulate({ userId: req.user.userId }, req.params.orderId, outcome);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Simulated payment processed', data });
});

export const devPaymentController = { simulate };
