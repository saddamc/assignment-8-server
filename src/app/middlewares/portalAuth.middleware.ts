import { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import { Secret } from "jsonwebtoken";
import { SellerMembershipStatus, StoreStatus, UserStatus, AdminAccountStatus } from "@prisma/client";
import config from "../../config";
import ApiError from "../errors/ApiError";
import { jwtHelper } from "../helper/jwtHelper";
import { prisma } from "../shared/prisma";
import {
  PORTAL_CONFIG,
  PortalKey,
  hasPermission,
  resolveSellerPermissions,
} from "../shared/portalAuth";

function extractToken(req: Request, portal: PortalKey): string | null {
  const cfg = PORTAL_CONFIG[portal];
  const cookieToken = req.cookies?.[cfg.accessCookie];
  if (cookieToken) return cookieToken;

  if (portal === "customer" && req.cookies?.accessToken) {
    return req.cookies.accessToken;
  }

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return null;
}

/**
 * Customer Portal guard:
 * - Requires JWT signed for audience "cabro-customer"
 * - Validates CustomerSession (if sid present) is active & unrevoked
 * - Blocks AdminAccount or non-active users
 */
export const requireCustomerPortal = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  try {
    const token = extractToken(req, "customer");
    if (!token) {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Customer authentication required.");
    }

    let decoded;
    try {
      decoded = jwtHelper.verifyToken(
        token,
        config.jwt.jwt_secret as Secret,
        PORTAL_CONFIG.customer.audience
      );
    } catch {
      throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid or wrong-portal token for Customer Portal.");
    }

    if (decoded.portal !== "customer" || !decoded.userId) {
      throw new ApiError(httpStatus.FORBIDDEN, "Token is not authorized for Customer Portal.");
    }

    if (decoded.sid) {
      const session = await prisma.customerSession.findUnique({
        where: { id: decoded.sid },
      });
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Customer session has expired or been revoked.");
      }
      await prisma.customerSession.update({
        where: { id: session.id },
        data: { lastActiveAt: new Date() },
      }).catch(() => {});
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, email: true, role: true, status: true },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new ApiError(httpStatus.FORBIDDEN, "Customer account is inactive or blocked.");
    }

    req.user = {
      userId: user.id,
      email: user.email,
      role: user.role,
    };
    req.portalContext = {
      portal: "customer",
      sessionId: decoded.sid || "",
      userId: user.id,
      permissions: ["customer.*"],
      mfaVerified: false,
    };

    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Seller Center guard:
 * - Requires JWT signed for audience "cabro-seller"
 * - Validates SellerSession is active & unrevoked
 * - Scopes access to a verified SellerMembership on the requested/active Store
 * - Enforces Store.status === APPROVED (unless requireApprovedStore: false)
 * - Enforces optional MFA step-up & granular store permissions
 */
export const requireSellerPortal = (options?: {
  requireApprovedStore?: boolean;
  requireMfa?: boolean;
  permissions?: string[];
}) => {
  const requireApproved = options?.requireApprovedStore ?? true;
  const requireMfa = options?.requireMfa ?? false;
  const requiredPermissions = options?.permissions ?? [];

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = extractToken(req, "seller");
      if (!token) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Seller Center authentication required.");
      }

      let decoded;
      try {
        decoded = jwtHelper.verifyToken(
          token,
          config.jwt.jwt_secret as Secret,
          PORTAL_CONFIG.seller.audience
        );
      } catch {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid or wrong-portal token for Seller Center.");
      }

      if (decoded.portal !== "seller" || !decoded.userId || !decoded.sid) {
        throw new ApiError(httpStatus.FORBIDDEN, "Token is not authorized for Seller Center.");
      }

      const session = await prisma.sellerSession.findUnique({
        where: { id: decoded.sid },
      });

      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Seller session has expired or been revoked.");
      }

      if (requireMfa && !session.mfaVerifiedAt) {
        throw new ApiError(
          httpStatus.FORBIDDEN,
          "MFA step-up verification is required for this seller operation."
        );
      }

      const user = await prisma.user.findUnique({
        where: { id: decoded.userId },
        select: { id: true, email: true, role: true, status: true },
      });

      if (!user || user.status !== UserStatus.ACTIVE) {
        throw new ApiError(httpStatus.FORBIDDEN, "Seller user account is inactive or blocked.");
      }

      const requestedStoreId =
        (req.headers["x-store-id"] as string | undefined) ||
        (req.params?.storeId as string | undefined) ||
        session.activeStoreId ||
        decoded.storeId;

      if (!requestedStoreId) {
        throw new ApiError(httpStatus.FORBIDDEN, "No active store selected for this seller session.");
      }

      const membership = await prisma.sellerMembership.findUnique({
        where: {
          userId_storeId: {
            userId: user.id,
            storeId: requestedStoreId,
          },
        },
        include: { store: true },
      });

      if (!membership || membership.status !== SellerMembershipStatus.ACTIVE) {
        throw new ApiError(
          httpStatus.FORBIDDEN,
          "You do not have active membership access to this store."
        );
      }

      if (membership.store.isDeleted) {
        throw new ApiError(httpStatus.FORBIDDEN, "Store is no longer active.");
      }

      if (requireApproved && membership.store.status !== StoreStatus.APPROVED) {
        throw new ApiError(
          httpStatus.FORBIDDEN,
          "Store is pending approval. Store management is unavailable until approved."
        );
      }

      const effectivePermissions = resolveSellerPermissions(
        membership.role,
        membership.permissions
      );

      for (const perm of requiredPermissions) {
        if (!hasPermission(effectivePermissions, perm)) {
          throw new ApiError(
            httpStatus.FORBIDDEN,
            `Missing required store permission: ${perm}`
          );
        }
      }

      await prisma.sellerSession.update({
        where: { id: session.id },
        data: { lastActiveAt: new Date() },
      }).catch(() => {});

      req.user = {
        userId: user.id,
        email: membership.store.legacySellerEmail || user.email,
        role: user.role,
      };
      req.portalContext = {
        portal: "seller",
        sessionId: session.id,
        userId: user.id,
        storeId: membership.store.id,
        storeStatus: membership.store.status,
        legacySellerEmail: membership.store.legacySellerEmail,
        membershipRole: membership.role,
        permissions: effectivePermissions,
        mfaVerified: Boolean(session.mfaVerifiedAt),
      };

      next();
    } catch (err) {
      next(err);
    }
  };
};

/**
 * Admin Console guard:
 * - Requires JWT signed for audience "cabro-admin"
 * - Validates AdminSession is active, unrevoked, and MFA-verified
 * - Validates AdminAccount is ACTIVE (completely separate from public User model)
 * - Enforces fine-grained AdminPermission keys and optional recent reauthentication
 */
export const requireAdminPortal = (options?: {
  permissions?: string[];
  requireReauth?: boolean;
}) => {
  const requiredPermissions = options?.permissions ?? [];
  const requireReauth = options?.requireReauth ?? false;

  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = extractToken(req, "admin");
      if (!token) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Admin Console authentication required.");
      }

      let decoded;
      try {
        decoded = jwtHelper.verifyToken(
          token,
          config.jwt.jwt_secret as Secret,
          PORTAL_CONFIG.admin.audience
        );
      } catch {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid or wrong-portal token for Admin Console.");
      }

      if (decoded.portal !== "admin" || !decoded.adminAccountId || !decoded.sid) {
        throw new ApiError(httpStatus.FORBIDDEN, "Token is not authorized for Admin Console.");
      }

      const session = await prisma.adminSession.findUnique({
        where: { id: decoded.sid },
      });

      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new ApiError(httpStatus.UNAUTHORIZED, "Admin session has expired or been revoked.");
      }

      if (!session.mfaVerifiedAt) {
        throw new ApiError(httpStatus.FORBIDDEN, "Mandatory Admin MFA verification has not been completed.");
      }

      if (requireReauth) {
        const reauthWindowMs = 10 * 60 * 1000;
        if (
          !session.reauthVerifiedAt ||
          Date.now() - session.reauthVerifiedAt.getTime() > reauthWindowMs
        ) {
          throw new ApiError(
            httpStatus.FORBIDDEN,
            "Recent password reauthentication is required for this sensitive admin action."
          );
        }
      }

      const adminAccount = await prisma.adminAccount.findUnique({
        where: { id: decoded.adminAccountId },
        include: {
          role: {
            include: {
              permissions: {
                include: { permission: true },
              },
            },
          },
        },
      });

      if (!adminAccount || adminAccount.status !== AdminAccountStatus.ACTIVE) {
        throw new ApiError(httpStatus.FORBIDDEN, "Admin account is inactive or suspended.");
      }

      const grantedPermissions = adminAccount.role.permissions.map(
        (rp) => rp.permission.key
      );

      for (const perm of requiredPermissions) {
        if (!hasPermission(grantedPermissions, perm)) {
          throw new ApiError(
            httpStatus.FORBIDDEN,
            `Missing required admin permission: ${perm}`
          );
        }
      }

      await prisma.adminSession.update({
        where: { id: session.id },
        data: { lastActiveAt: new Date() },
      }).catch(() => {});

      req.user = {
        userId: adminAccount.id,
        email: adminAccount.email,
        role: "ADMIN",
      };
      req.portalContext = {
        portal: "admin",
        sessionId: session.id,
        adminAccountId: adminAccount.id,
        permissions: grantedPermissions,
        mfaVerified: Boolean(session.mfaVerifiedAt),
        reauthVerifiedAt: session.reauthVerifiedAt,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
};
