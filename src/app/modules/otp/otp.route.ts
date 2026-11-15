import { Router } from 'express';
import { otpController } from './otp.controller';
import { limiter } from '../../utils/limiter';
import { legacySignup } from '../../middleware/legacySignup';
export const otpRoutes = Router();

otpRoutes.patch('/resend-otp', legacySignup, limiter.resendOtpLimiter, otpController.resendOtp);

