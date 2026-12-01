import { NextFunction, Request, Response } from "express";
import { Secret } from "jsonwebtoken";
import httpStatus from "http-status";
import { UserRole, UserStatus, SellerMembershipStatus, AdminAccountStatus } from "@prisma/client";
import { jwtHelper } from "../helper/jwtHelper";
import ApiError from "../errors/ApiError";
import config from "../../config";
import { IJWTPayload } from "../types/common";
import { prisma } from "../shared/prisma";
import { PORTAL_CONFIG, resolveSellerPermissions } from "../shared/portalAuth";

/**
 * Portal-aware authorization middleware for existing marketplace routes.
 * - Preserves existing customer login compatibility (`accessToken` cookie or Bearer token)
 * - Enforces strict portal audience isolation when portal tokens are used
 * - Rejects unverified/revoked sessions and prevents cross-portal privilege escalation
 */
const auth = (...roles: string[]) => {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const bearer = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : null;

      // Pick the highest-privilege matching portal cookie for the route's allowed roles
      let token: string | null = bearer;
      if (!token) {
        if (roles.includes(UserRole.ADMIN) && req.cookies?.cabro_admin_access) {
          token = req.cookies.cabro_admin_access;
        } else if (roles.includes(UserRole.SELLER) && req.cookies?.cabro_seller_access) {
          token = req.cookies.cabro_seller_access;
        } else if (req.cookies?.cabro_customer_access) {
          token = req.cookies.cabro_customer_access;
        } else if (req.cookies?.accessToken) {
          token = req.cookies.accessToken;
        }
      }

      if (!token) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "You are not authorized!");
      }

      const decoded = jwtHelper.verifyToken(
        token,
        config.jwt.jwt_secret as Secret
      ) as IJWTPayload & {
        aud?: string;
        portal?: string;
        sid?: string;
        adminAccountId?: string;
        storeId?: string;
      };

      // Portal-scoped Admin token
      if (decoded.aud === PORTAL_CONFIG.admin.audience || decoded.portal === "admin") {
        if (roles.length && !roles.includes(UserRole.ADMIN)) {
          throw new ApiError(httpStatus.FORBIDDEN, "Admin tokens cannot access non-admin portal routes.");
        }
        if (!decoded.sid || !decoded.adminAccountId) {
          throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid admin session token.");
        }
        const session = await prisma.adminSession.findUnique({ where: { id: decoded.sid } });
        if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.mfaVerifiedAt) {
          throw new ApiError(httpStatus.UNAUTHORIZED, "Admin session expired, revoked, or missing MFA.");
        }
        const adminAccount = await prisma.adminAccount.findUnique({
          where: { id: decoded.adminAccountId },
          include: { role: { include: { permissions: { include: { permission: true } } } } },
        });
        if (!adminAccount || adminAccount.status !== AdminAccountStatus.ACTIVE) {
          throw new ApiError(httpStatus.FORBIDDEN, "Admin account is inactive or suspended.");
        }
        req.user = { userId: adminAccount.id, email: adminAccount.email, role: UserRole.ADMIN };
        req.portalContext = {
          portal: "admin",
          sessionId: session.id,
          adminAccountId: adminAccount.id,
          permissions: adminAccount.role.permissions.map((p) => p.permission.key),
          mfaVerified: true,
          reauthVerifiedAt: session.reauthVerifiedAt,
        };
        return next();
      }

      // Portal-scoped Seller token
      if (decoded.aud === PORTAL_CONFIG.seller.audience || decoded.portal === "seller") {
        if (roles.length && !roles.includes(UserRole.SELLER)) {
          throw new ApiError(httpStatus.FORBIDDEN, "Seller tokens cannot access this portal route.");
        }
        if (!decoded.sid || !decoded.userId) {
          throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid seller session token.");
        }
        const session = await prisma.sellerSession.findUnique({ where: { id: decoded.sid } });
        if (!session || session.revokedAt || session.expiresAt <= new Date()) {
          throw new ApiError(httpStatus.UNAUTHORIZED, "Seller session expired or revoked.");
        }
        const storeId =
          (req.headers["x-store-id"] as string | undefined) ||
          session.activeStoreId ||
          decoded.storeId;
        if (!storeId) {
          throw new ApiError(httpStatus.FORBIDDEN, "No active store selected.");
        }
        const membership = await prisma.sellerMembership.findUnique({
          where: { userId_storeId: { userId: decoded.userId, storeId } },
          include: { store: true },
        });
        if (!membership || membership.status !== SellerMembershipStatus.ACTIVE || membership.store.isDeleted) {
          throw new ApiError(httpStatus.FORBIDDEN, "Unauthorized store membership.");
        }
        req.user = {
          userId: decoded.userId,
          email: membership.store.legacySellerEmail || decoded.email,
          role: UserRole.SELLER,
        };
        req.portalContext = {
          portal: "seller",
          sessionId: session.id,
          userId: decoded.userId,
          storeId: membership.store.id,
          storeStatus: membership.store.status,
          legacySellerEmail: membership.store.legacySellerEmail,
          membershipRole: membership.role,
          permissions: resolveSellerPermissions(membership.role, membership.permissions),
          mfaVerified: Boolean(session.mfaVerifiedAt),
        };
        return next();
      }

      // Customer token (portal-scoped or legacy customer token)
      if (decoded.aud && decoded.aud !== PORTAL_CONFIG.customer.audience) {
        throw new ApiError(httpStatus.FORBIDDEN, "Token audience mismatch.");
      }

      if (decoded.sid) {
        const session = await prisma.customerSession.findUnique({ where: { id: decoded.sid } });
        if (!session || session.revokedAt || session.expiresAt <= new Date()) {
          throw new ApiError(httpStatus.UNAUTHORIZED, "Customer session expired or revoked.");
        }
      }

      // Legacy tokens without portal audience are ONLY permitted for CUSTOMER role
      if (!decoded.aud && decoded.role !== UserRole.CUSTOMER) {
        throw new ApiError(
          httpStatus.FORBIDDEN,
          "Portal-scoped authentication is required for Seller Center and Admin Console."
        );
      }

      if (decoded.userId) {
        const user = await prisma.user.findUnique({
          where: { id: decoded.userId },
          select: { status: true },
        });
        if (!user || user.status !== UserStatus.ACTIVE) {
          throw new ApiError(httpStatus.FORBIDDEN, "Account is blocked or inactive.");
        }
      }

      req.user = decoded;
      if (roles.length && !roles.includes(decoded.role)) {
        throw new ApiError(httpStatus.FORBIDDEN, "You do not have permission to access this resource!");
      }

      next();
    } catch (err) {
      next(err);
    }
  };
};

export default auth;
