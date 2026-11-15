import { Router } from "express";
import { userRoutes } from "../modules/user/user.route";
import { authRoutes } from "../modules/auth/auth.route";
import { otpRoutes } from "../modules/otp/otp.route";
import { settingsRoutes } from "../modules/setting/setting.route";
import { contactUsRoutes } from "../modules/contactUs/contactUs.route";
import { healthRoutes } from "../modules/health/health.route";
import { walletRoutes } from "../modules/wallet/wallet.route";
import { refundRoutes } from "../modules/refund/refund.route";
import { recoveryRoutes } from "../modules/doctorEarning/recovery.route";
import { callRoutes } from "../modules/call/call.route";
import { prescriptionCallRoutes, prescriptionRoutes } from "../modules/prescription/prescription.route";
import { adminWithdrawalRoutes, doctorFinanceRoutes } from "../modules/withdrawalRequest/withdrawal.route";
import { doctorPublicRoutes, doctorSelfRoutes } from "../modules/doctor/doctor.route";
import {
  adminVerificationRoutes,
  doctorVerificationRoutes,
} from "../modules/doctorVerification/doctorVerification.route";
import {
  adminRatingRoutes,
  callRatingRoutes,
  doctorRatingRoutes,
} from "../modules/rating/rating.route";

const router = Router();

const moduleRoutes = [
  {
    path: '/health',
    route: healthRoutes,
  },
  {
    path: '/users',
    route: userRoutes,
  },
  {
    path: '/auth',
    route: authRoutes,
  },
  {
    path: "/otp",
    route: otpRoutes
  },
  {
    path: "/settings",
    route: settingsRoutes
  },

  {
    path: "/contactUs",
    route: contactUsRoutes
  },
  {
    path: "/wallet",
    route: walletRoutes
  },
  {
    path: "/admin/refunds",
    route: refundRoutes
  },
  {
    path: "/admin/recoveries",
    route: recoveryRoutes
  },
  {
    path: "/calls",
    route: callRoutes
  },
  {
    path: "/calls",
    route: prescriptionCallRoutes
  },
  {
    path: "/calls",
    route: callRatingRoutes
  },
  {
    path: "/prescriptions",
    route: prescriptionRoutes
  },
  {
    path: "/doctor",
    route: doctorFinanceRoutes
  },
  {
    path: "/doctor",
    route: doctorSelfRoutes
  },
  {
    path: "/doctor",
    route: doctorVerificationRoutes
  },
  {
    path: "/doctors",
    route: doctorRatingRoutes
  },
  {
    path: "/doctors",
    route: doctorPublicRoutes
  },
  {
    path: "/admin/withdrawals",
    route: adminWithdrawalRoutes
  },
  {
    path: "/admin/verifications",
    route: adminVerificationRoutes
  },
  {
    path: "/admin/ratings",
    route: adminRatingRoutes
  }

];

moduleRoutes.forEach((route) => router.use(route.path, route.route));

export default router;