import { Router } from "express";
import { userRoutes } from "../modules/user/user.route";
import { consentRoutes } from "../modules/consent/consent.route";
import { favouriteRoutes } from "../modules/favourite/favourite.route";
import { authRoutes } from "../modules/auth/auth.route";
import { otpRoutes } from "../modules/otp/otp.route";
import { settingsRoutes } from "../modules/setting/setting.route";
import { contactUsRoutes } from "../modules/contactUs/contactUs.route";
import { healthRoutes } from "../modules/health/health.route";
import { walletRoutes } from "../modules/wallet/wallet.route";
import { refundRoutes } from "../modules/refund/refund.route";
import { recoveryRoutes } from "../modules/doctorEarning/recovery.route";
import { callRoutes } from "../modules/call/call.route";
import { callPhotoRoutes } from "../modules/callPhoto/callPhoto.route";
import { adminStatsRoutes } from "../modules/adminStats/adminStats.route";
import { localStorageRoutes } from "../modules/storage/localStorage.route";
import { devPaymentRoutes } from "../modules/payment/devPayment.route";
import { adminPrescriptionRoutes, prescriptionCallRoutes, prescriptionRoutes } from "../modules/prescription/prescription.route";
import { adminWithdrawalRoutes, doctorFinanceRoutes } from "../modules/withdrawalRequest/withdrawal.route";
import {
  adminDoctorRoutes,
  doctorPublicRoutes,
  doctorSelfRoutes,
} from "../modules/doctor/doctor.route";
import { adminRateRequestRoutes, doctorRateRequestRoutes } from "../modules/rateRequest/rateRequest.route";
import { adminPlatformSettingRoutes } from "../modules/platformSetting/platformSetting.route";
import {
  adminVerificationRoutes,
  doctorVerificationRoutes,
} from "../modules/doctorVerification/doctorVerification.route";
import {
  adminRatingRoutes,
  callRatingRoutes,
  doctorRatingRoutes,
  doctorSelfRatingRoutes,
} from "../modules/rating/rating.route";
import { deviceTokenRoutes } from "../modules/deviceToken/deviceToken.route";
import { notificationSettingRoutes } from "../modules/notificationSetting/notificationSetting.route";
import { notificationRoutes } from "../modules/notification/notification.route";
import { adminListRoutes } from "../modules/adminList/adminList.route";
import { adminFindingRoutes } from "../modules/reconciliationFinding/finding.route";
import { publicConfigRoutes } from "../modules/publicConfig/publicConfig.route";

const router = Router();

const moduleRoutes = [
  {
    path: '/health',
    route: healthRoutes,
  },
  {
    // Public, no auth: GET /config/public
    path: '/config',
    route: publicConfigRoutes,
  },
  {
    path: '/device-tokens',
    route: deviceTokenRoutes,
  },
  {
    // /settings must register before list/:id routes (settings router mounted first).
    path: '/notifications',
    route: notificationSettingRoutes,
  },
  {
    path: '/notifications',
    route: notificationRoutes,
  },
  {
    path: '/patients/me/favourites',
    route: favouriteRoutes,
  },
  {
    // Before /users so no user route can shadow it.
    path: '/users/me/consents',
    route: consentRoutes,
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
    // Development only: PAYMENT_PROVIDER=simulated top-ups (404 with Razorpay).
    path: "/dev/payments",
    route: devPaymentRoutes
  },
  {
    // Development only: STORAGE_DRIVER=local signed downloads (404 with S3).
    path: "/storage/local",
    route: localStorageRoutes
  },
  {
    path: "/admin/stats",
    route: adminStatsRoutes
  },
  {
    path: "/admin/prescriptions",
    route: adminPrescriptionRoutes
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
    route: callPhotoRoutes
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
    path: "/doctor",
    route: doctorSelfRatingRoutes
  },
  {
    path: "/doctor",
    route: doctorRateRequestRoutes
  },
  {
    path: "/admin/rate-requests",
    route: adminRateRequestRoutes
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
    path: "/admin/doctors",
    route: adminDoctorRoutes
  },
  {
    path: "/admin/settings",
    route: adminPlatformSettingRoutes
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
  },
  {
    // Admin read-only lists: /admin/doctors, /patients, /calls, /transactions, /payment-orders
    path: "/admin",
    route: adminListRoutes
  },
  {
    // Findings and alert digest history (Task 9.11): /admin/findings, /admin/alert-digests
    path: "/admin",
    route: adminFindingRoutes
  }

];

moduleRoutes.forEach((route) => router.use(route.path, route.route));

export default router;