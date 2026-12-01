import express from 'express';
import { AuthController } from './auth.controller';
import auth from '../../middlewares/auth';
import { UserRole } from '@prisma/client';
import validateRequest from '../../middlewares/validateRequest';
import { AuthValidation } from './auth.validation';
import { authRateLimiter } from '../../middlewares/rateLimiter';

const router = express.Router();

// Public routes
router.post(
    "/register",
    authRateLimiter,
    validateRequest(AuthValidation.registerValidationSchema),
    AuthController.register
);

router.post(
    "/login",
    authRateLimiter,
    validateRequest(AuthValidation.loginValidationSchema),
    AuthController.login
);

router.post(
    "/logout",
    AuthController.logout
);

router.post(
    "/refresh-token",
    AuthController.refreshToken
);

router.post(
    "/forgot-password",
    authRateLimiter,
    validateRequest(AuthValidation.forgotPasswordValidationSchema),
    AuthController.forgotPassword
);

router.post(
    "/reset-password",
    authRateLimiter,
    validateRequest(AuthValidation.resetPasswordValidationSchema),
    AuthController.resetPassword
);

router.post(
    "/send-sms-otp",
    authRateLimiter,
    validateRequest(AuthValidation.sendSmsOtpValidationSchema),
    AuthController.sendSmsOtp
);

router.post(
    "/verify-sms-otp",
    authRateLimiter,
    validateRequest(AuthValidation.verifySmsOtpValidationSchema),
    AuthController.verifySmsOtp
);

router.post(
    "/send-email-otp",
    authRateLimiter,
    validateRequest(AuthValidation.sendEmailOtpValidationSchema),
    AuthController.sendEmailOtp
);

router.post(
    "/verify-email-otp",
    authRateLimiter,
    validateRequest(AuthValidation.verifyEmailOtpValidationSchema),
    AuthController.verifyEmailOtp
);

router.post(
    "/send-login-email-otp",
    authRateLimiter,
    validateRequest(AuthValidation.sendEmailOtpValidationSchema),
    AuthController.sendLoginEmailOtp
);

router.post(
    "/login-with-email-otp",
    authRateLimiter,
    validateRequest(AuthValidation.loginWithEmailOtpValidationSchema),
    AuthController.loginWithEmailOtp
);

router.post(
    "/login-with-otp",
    authRateLimiter,
    AuthController.loginWithOtp
);

// Protected routes
router.post(
    "/change-password",
    auth(UserRole.ADMIN, UserRole.CUSTOMER, UserRole.SELLER),
    validateRequest(AuthValidation.changePasswordValidationSchema),
    AuthController.changePassword
);

router.get(
    "/google",
    AuthController.googleInitiate
);

router.get(
    "/google/callback",
    AuthController.googleCallback
);

router.get(
    "/me",
    AuthController.getMe
);

export const authRoutes = router;
