import { Request, Response } from 'express';
import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync';
import sendResponse from '../../utils/sendResponse';
import { authService, RequestMeta } from './auth.service';
import { phoneVerificationService } from './phoneVerification.service';
import { socialSignInService } from './socialSignIn.service';
import { authBodies } from './auth.validation';

// Controllers only unwrap the request and delegate. The subject of every authenticated
// call comes from req.user (the verified token), never from the body.
const metaOf = (req: Request): RequestMeta => ({
  ip: req.ip || '',
  userAgent: req.get('User-Agent') || '',
});

const register = catchAsync(async (req: Request, res: Response) => {
  const { name, email, password, role, phone } = req.body;
  const result = await authService.register({ name, email, password, role, phone }, metaOf(req));
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: 'If this email can be registered, a verification code has been sent to it',
    data: result,
  });
});

const login = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.login(
    { email: req.body.email, password: req.body.password },
    metaOf(req),
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Logged in successfully',
    data: result,
  });
});

const signedIn = (res: Response, result: { isNewUser: boolean }) =>
  sendResponse(res, {
    statusCode: result.isNewUser ? httpStatus.CREATED : httpStatus.OK,
    success: true,
    message: result.isNewUser ? 'Account created' : 'Logged in successfully',
    data: result,
  });

const google = catchAsync(async (req: Request, res: Response) => {
  const result = await socialSignInService.socialSignIn(
    'google',
    { token: req.body.idToken, role: req.body.role },
    metaOf(req),
  );
  signedIn(res, result);
});

// authorizationCode is validated but not exchanged with Apple (that needs the team's
// private key); the identity token alone proves the sign-in.
const apple = catchAsync(async (req: Request, res: Response) => {
  const fullName = req.body.fullName
    ? { givenName: req.body.fullName.givenName ?? undefined, familyName: req.body.fullName.familyName ?? undefined }
    : undefined;
  const result = await socialSignInService.socialSignIn(
    'apple',
    { token: req.body.identityToken, role: req.body.role, fullName },
    metaOf(req),
  );
  signedIn(res, result);
});

const refresh = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.refresh(req.body.refreshToken, metaOf(req));
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Token refreshed successfully',
    data: result,
  });
});

const logout = catchAsync(async (req: Request, res: Response) => {
  await authService.logout(req.body.refreshToken);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Logged out', data: null });
});

const logoutAll = catchAsync(async (req: Request, res: Response) => {
  await authService.logoutAll({ userId: req.user.userId });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Logged out of all devices',
    data: null,
  });
});

const forgotPassword = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.forgotPassword({ email: req.body.email }, metaOf(req));
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'If the email is registered, a one time code has been sent to it',
    data: result,
  });
});

const resetPassword = catchAsync(async (req: Request, res: Response) => {
  await authService.resetPassword(
    { email: req.body.email, otp: req.body.otp, newPassword: req.body.newPassword },
    metaOf(req),
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Password reset successfully. Please sign in again.',
    data: null,
  });
});

const verifyEmail = catchAsync(async (req: Request, res: Response) => {
  const result = await authService.verifyEmail({ email: req.body.email, otp: req.body.otp }, metaOf(req));
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Email verified', data: result });
});

const changePassword = catchAsync(async (req: Request, res: Response) => {
  const { newPassword, oldPassword } = req.body;

  const result = await authService.changePassword(
    { userId: req.user.userId as string },
    { newPassword, oldPassword },
    metaOf(req),
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: 'Password changed. Every other session has been signed out',
    data: result,
  });
});

const sendPhoneOtp = catchAsync(async (req: Request, res: Response) => {
  const result = await phoneVerificationService.sendOtp(
    { userId: req.user.userId, role: req.user.role },
    req.ip || '',
    authBodies.phoneSendBody.parse(req.body ?? {}).phone,
  );
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'OTP sent to your phone', data: result });
});

const verifyPhoneOtp = catchAsync(async (req: Request, res: Response) => {
  const result = await phoneVerificationService.verifyOtp(
    { userId: req.user.userId, role: req.user.role },
    req.body.otp,
  );
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Phone number verified', data: result });
});

export const authController = {
  register,
  login,
  google,
  apple,
  refresh,
  logout,
  logoutAll,
  forgotPassword,
  resetPassword,
  verifyEmail,
  changePassword,
  sendPhoneOtp,
  verifyPhoneOtp,
};
