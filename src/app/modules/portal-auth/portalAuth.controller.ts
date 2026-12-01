import { Request, Response } from "express";
import httpStatus from "http-status";
import catchAsync from "../../shared/catchAsync";
import sendResponse from "../../shared/sendResponse";
import { prisma } from "../../shared/prisma";
import {
  PORTAL_CONFIG,
  clearPortalCookies,
  getClientMeta,
  setPortalCookies,
} from "../../shared/portalAuth";
import * as PortalAuthService from "./portalAuth.service";
import ApiError from "../../errors/ApiError";

// ─── Customer Portal Controllers ──────────────────────────────────────────────

export const customerLogin = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.customerLogin(req.body, getClientMeta(req));
  setPortalCookies(res, "customer", result.accessToken, result.refreshToken, true);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer logged in successfully.",
    data: {
      user: result.user,
      sessionId: result.sessionId,
      accessToken: result.accessToken,
    },
  });
});

export const customerRefresh = catchAsync(async (req: Request, res: Response) => {
  const rawToken =
    req.cookies?.[PORTAL_CONFIG.customer.refreshCookie] ||
    req.cookies?.refreshToken ||
    req.body?.refreshToken;
  if (!rawToken) throw new ApiError(httpStatus.UNAUTHORIZED, "Missing customer refresh token.");

  const result = await PortalAuthService.customerRefresh(rawToken);
  setPortalCookies(res, "customer", result.accessToken, result.refreshToken, true);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer token refreshed.",
    data: result,
  });
});

export const customerLogout = catchAsync(async (req: Request, res: Response) => {
  if (req.portalContext?.sessionId) {
    await PortalAuthService.revokeCustomerSession(
      req.portalContext.sessionId,
      req.portalContext.userId
    );
  }
  clearPortalCookies(res, "customer", true);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer logged out.",
    data: null,
  });
});

export const customerSessions = catchAsync(async (req: Request, res: Response) => {
  const sessions = await prisma.customerSession.findMany({
    where: { userId: req.portalContext!.userId },
    select: {
      id: true,
      ipAddress: true,
      userAgent: true,
      lastActiveAt: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer sessions fetched.",
    data: sessions,
  });
});

export const revokeCustomerSession = catchAsync(async (req: Request, res: Response) => {
  await PortalAuthService.revokeCustomerSession(
    String(req.params.sessionId),
    req.portalContext!.userId
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer session revoked.",
    data: null,
  });
});

// ─── Seller Center Controllers ────────────────────────────────────────────────

export const sellerLogin = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.sellerLogin(req.body, getClientMeta(req));
  setPortalCookies(res, "seller", result.accessToken, result.refreshToken, false);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller Center login successful.",
    data: {
      user: result.user,
      activeStore: result.activeStore,
      stores: result.stores,
      sessionId: result.sessionId,
      accessToken: result.accessToken,
    },
  });
});

export const sellerApply = catchAsync(async (req: Request, res: Response) => {
  const store = await PortalAuthService.applyForSellerStore(
    req.portalContext!.userId!,
    req.body
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Seller store application submitted and pending admin approval.",
    data: store,
  });
});

export const sellerApplicationStatus = catchAsync(async (req: Request, res: Response) => {
  const memberships = await prisma.sellerMembership.findMany({
    where: { userId: req.portalContext!.userId },
    include: { store: true },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller application status retrieved.",
    data: memberships.map((m) => ({
      storeId: m.store.id,
      storeName: m.store.name,
      status: m.store.status,
      role: m.role,
    })),
  });
});

export const sellerStoreSummary = catchAsync(async (req: Request, res: Response) => {
  const storeId = req.portalContext!.storeId!;
  const store = await prisma.store.findUnique({ where: { id: storeId } });
  const productCount = store?.legacySellerEmail
    ? await prisma.product.count({ where: { sellerEmail: store.legacySellerEmail, isDeleted: false } })
    : 0;

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Approved store summary retrieved.",
    data: {
      store,
      productCount,
      membershipRole: req.portalContext!.membershipRole,
      permissions: req.portalContext!.permissions,
    },
  });
});

export const sellerTeamList = catchAsync(async (req: Request, res: Response) => {
  const members = await prisma.sellerMembership.findMany({
    where: { storeId: req.portalContext!.storeId! },
    include: { user: { select: { id: true, name: true, email: true, status: true } } },
    orderBy: { createdAt: "asc" },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Store team members retrieved.",
    data: members,
  });
});

export const sellerTeamInvite = catchAsync(async (req: Request, res: Response) => {
  const member = await PortalAuthService.inviteSellerEmployee(
    req.portalContext!.userId!,
    req.portalContext!.storeId!,
    req.body
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Seller employee account added to store.",
    data: member,
  });
});

export const sellerMfaSend = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.sendSellerMfaCode(req.portalContext!.userId!);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller MFA code sent.",
    data: result,
  });
});

export const sellerMfaVerify = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.verifySellerMfaCode(
    req.portalContext!.userId!,
    req.portalContext!.sessionId,
    req.body.otp
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller MFA step-up verified.",
    data: result,
  });
});

export const sellerRefresh = catchAsync(async (req: Request, res: Response) => {
  const rawToken = req.cookies?.[PORTAL_CONFIG.seller.refreshCookie] || req.body?.refreshToken;
  if (!rawToken) throw new ApiError(httpStatus.UNAUTHORIZED, "Missing seller refresh token.");
  const result = await PortalAuthService.sellerRefresh(rawToken);
  setPortalCookies(res, "seller", result.accessToken, result.refreshToken, false);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller token refreshed.",
    data: result,
  });
});

export const sellerLogout = catchAsync(async (req: Request, res: Response) => {
  if (req.portalContext?.sessionId) {
    await PortalAuthService.revokeSellerSession(
      req.portalContext.sessionId,
      req.portalContext.userId
    );
  }
  clearPortalCookies(res, "seller", false);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller logged out.",
    data: null,
  });
});

export const sellerSessions = catchAsync(async (req: Request, res: Response) => {
  const sessions = await prisma.sellerSession.findMany({
    where: { userId: req.portalContext!.userId },
    select: {
      id: true,
      activeStoreId: true,
      mfaVerifiedAt: true,
      ipAddress: true,
      userAgent: true,
      lastActiveAt: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller sessions retrieved.",
    data: sessions,
  });
});

export const revokeSellerSession = catchAsync(async (req: Request, res: Response) => {
  await PortalAuthService.revokeSellerSession(
    String(req.params.sessionId),
    req.portalContext!.userId
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Seller session revoked.",
    data: null,
  });
});

// ─── Admin Console Controllers ────────────────────────────────────────────────

export const adminLoginStart = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.adminLoginStart(req.body, getClientMeta(req));
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin MFA verification required.",
    data: result,
  });
});

export const adminLoginVerifyMfa = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.adminLoginVerifyMfa(req.body, getClientMeta(req));
  setPortalCookies(res, "admin", result.accessToken, result.refreshToken, false);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin Console login successful.",
    data: {
      admin: result.admin,
      sessionId: result.sessionId,
      accessToken: result.accessToken,
    },
  });
});

export const adminReauth = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.adminReauthenticate(
    req.portalContext!.adminAccountId!,
    req.portalContext!.sessionId,
    req.body.password,
    getClientMeta(req)
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin reauthentication verified.",
    data: result,
  });
});

export const adminMe = catchAsync(async (req: Request, res: Response) => {
  const admin = await prisma.adminAccount.findUnique({
    where: { id: req.portalContext!.adminAccountId! },
    select: {
      id: true,
      email: true,
      name: true,
      status: true,
      mfaEnabled: true,
      lastLoginAt: true,
      role: { select: { name: true } },
    },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin profile retrieved.",
    data: {
      ...admin,
      permissions: req.portalContext!.permissions,
    },
  });
});

export const adminInvite = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.inviteAdminAccount(
    req.portalContext!.adminAccountId!,
    req.body,
    getClientMeta(req)
  );
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Admin invitation created.",
    data: result,
  });
});

export const adminAcceptInvite = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.acceptAdminInvite(req.body);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin account activated.",
    data: result,
  });
});

export const adminApproveStore = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.adminApproveStore(
    req.portalContext!.adminAccountId!,
    String(req.params.storeId),
    Boolean(req.body.approved),
    getClientMeta(req)
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Store approval status updated.",
    data: result,
  });
});

export const adminAuditLogs = catchAsync(async (_req: Request, res: Response) => {
  const logs = await prisma.adminAuditLog.findMany({
    include: {
      adminAccount: { select: { id: true, email: true, name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin audit logs retrieved.",
    data: logs,
  });
});

export const adminPermissionsList = catchAsync(async (_req: Request, res: Response) => {
  const roles = await prisma.adminRole.findMany({
    include: {
      permissions: { include: { permission: true } },
    },
    orderBy: { name: "asc" },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin roles and permissions retrieved.",
    data: roles,
  });
});

export const adminRefresh = catchAsync(async (req: Request, res: Response) => {
  const rawToken = req.cookies?.[PORTAL_CONFIG.admin.refreshCookie] || req.body?.refreshToken;
  if (!rawToken) throw new ApiError(httpStatus.UNAUTHORIZED, "Missing admin refresh token.");
  const result = await PortalAuthService.adminRefresh(rawToken);
  setPortalCookies(res, "admin", result.accessToken, result.refreshToken, false);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin token refreshed.",
    data: result,
  });
});

export const adminLogout = catchAsync(async (req: Request, res: Response) => {
  if (req.portalContext?.sessionId) {
    await PortalAuthService.revokeAdminSession(
      req.portalContext.sessionId,
      req.portalContext.adminAccountId,
      getClientMeta(req)
    );
  }
  clearPortalCookies(res, "admin", false);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin logged out.",
    data: null,
  });
});

export const adminSessions = catchAsync(async (req: Request, res: Response) => {
  const sessions = await prisma.adminSession.findMany({
    where: { adminAccountId: req.portalContext!.adminAccountId! },
    select: {
      id: true,
      mfaVerifiedAt: true,
      reauthVerifiedAt: true,
      ipAddress: true,
      userAgent: true,
      lastActiveAt: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin sessions retrieved.",
    // `current` lets the UI avoid offering "revoke" on the session in use.
    data: { currentSessionId: req.portalContext!.sessionId, sessions },
  });
});

export const adminRevokeOtherSessions = catchAsync(async (req: Request, res: Response) => {
  const result = await PortalAuthService.revokeOtherAdminSessions(
    req.portalContext!.adminAccountId!,
    req.portalContext!.sessionId!,
    getClientMeta(req)
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Other admin sessions revoked.",
    data: result,
  });
});

export const revokeAdminSession = catchAsync(async (req: Request, res: Response) => {
  await PortalAuthService.revokeAdminSession(
    String(req.params.sessionId),
    req.portalContext!.adminAccountId!,
    getClientMeta(req)
  );
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Admin session revoked.",
    data: null,
  });
});
