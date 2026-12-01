import crypto from "crypto";
import { Request, Response } from "express";
import { Secret } from "jsonwebtoken";
import config from "../../config";
import { jwtHelper, PortalAudience } from "../helper/jwtHelper";
import { prisma } from "./prisma";

export type PortalKey = "customer" | "seller" | "admin";

export const PORTAL_CONFIG: Record<
  PortalKey,
  {
    audience: PortalAudience;
    accessCookie: string;
    refreshCookie: string;
    accessTtl: string;
    accessMaxAgeMs: number;
    refreshTtl: string;
    refreshMaxAgeMs: number;
    sameSite: "lax" | "strict";
  }
> = {
  customer: {
    audience: "cabro-customer",
    accessCookie: "cabro_customer_access",
    refreshCookie: "cabro_customer_refresh",
    accessTtl: "1h",
    accessMaxAgeMs: 60 * 60 * 1000,
    refreshTtl: "90d",
    refreshMaxAgeMs: 90 * 24 * 60 * 60 * 1000,
    sameSite: "lax",
  },
  seller: {
    audience: "cabro-seller",
    accessCookie: "cabro_seller_access",
    refreshCookie: "cabro_seller_refresh",
    accessTtl: "30m",
    accessMaxAgeMs: 30 * 60 * 1000,
    refreshTtl: "30d",
    refreshMaxAgeMs: 30 * 24 * 60 * 60 * 1000,
    sameSite: "lax",
  },
  admin: {
    audience: "cabro-admin",
    accessCookie: "cabro_admin_access",
    refreshCookie: "cabro_admin_refresh",
    accessTtl: "15m",
    accessMaxAgeMs: 15 * 60 * 1000,
    refreshTtl: "8h",
    refreshMaxAgeMs: 8 * 60 * 60 * 1000,
    sameSite: "strict",
  },
};

export function hashToken(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function generateNumericOtp(digits = 6): string {
  const min = Math.pow(10, digits - 1);
  const max = Math.pow(10, digits) - 1;
  return String(crypto.randomInt(min, max + 1));
}

export function getClientMeta(req: Request) {
  return {
    ipAddress: req.ip || req.socket.remoteAddress || null,
    userAgent: req.headers["user-agent"] || null,
  };
}

/**
 * Sets host-only HttpOnly cookies (no `Domain` attribute, so cookies are
 * never shared across subdomains).
 */
export function setPortalCookies(
  res: Response,
  portal: PortalKey,
  accessToken: string,
  refreshToken: string,
  includeLegacyCustomerAliases = false
) {
  const cfg = PORTAL_CONFIG[portal];
  const isProd = config.node_env === "production";

  res.cookie(cfg.accessCookie, accessToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: cfg.sameSite,
    maxAge: cfg.accessMaxAgeMs,
    path: "/",
  });

  res.cookie(cfg.refreshCookie, refreshToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: cfg.sameSite,
    maxAge: cfg.refreshMaxAgeMs,
    path: "/",
  });

  if (includeLegacyCustomerAliases && portal === "customer") {
    res.cookie("accessToken", accessToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      maxAge: cfg.accessMaxAgeMs,
      path: "/",
    });
    res.cookie("refreshToken", refreshToken, {
      httpOnly: true,
      secure: isProd,
      sameSite: "lax",
      maxAge: cfg.refreshMaxAgeMs,
      path: "/",
    });
  }
}

export function clearPortalCookies(
  res: Response,
  portal: PortalKey,
  includeLegacyCustomerAliases = false
) {
  const cfg = PORTAL_CONFIG[portal];
  res.clearCookie(cfg.accessCookie, { path: "/" });
  res.clearCookie(cfg.refreshCookie, { path: "/" });
  if (includeLegacyCustomerAliases && portal === "customer") {
    res.clearCookie("accessToken", { path: "/" });
    res.clearCookie("refreshToken", { path: "/" });
  }
}

export function signPortalTokens(
  portal: PortalKey,
  payload: Record<string, unknown>
) {
  const cfg = PORTAL_CONFIG[portal];
  const accessToken = jwtHelper.generateToken(
    payload,
    config.jwt.jwt_secret as Secret,
    cfg.accessTtl,
    cfg.audience
  );
  const refreshToken = jwtHelper.generateToken(
    payload,
    config.jwt.refresh_token_secret as Secret,
    cfg.refreshTtl,
    cfg.audience
  );
  return { accessToken, refreshToken };
}

export const SELLER_ROLE_PERMISSIONS: Record<string, string[]> = {
  OWNER: ["*"],
  MANAGER: [
    "store.read",
    "products.read",
    "products.write",
    "orders.read",
    "orders.manage",
    "shipping.manage",
    "analytics.read",
    "coupons.manage",
  ],
  STAFF: ["store.read", "products.read", "products.write", "orders.read"],
  FINANCE: ["store.read", "payouts.read", "payouts.request", "analytics.read"],
  FULFILLMENT: ["store.read", "orders.read", "orders.manage", "shipping.manage"],
};

export function resolveSellerPermissions(role: string, customPermissions: string[]): string[] {
  const base = SELLER_ROLE_PERMISSIONS[role] || [];
  return Array.from(new Set([...base, ...customPermissions]));
}

export function hasPermission(granted: string[], required: string): boolean {
  if (granted.includes("*")) return true;
  return granted.includes(required);
}

export async function writeAdminAuditLog(params: {
  adminAccountId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}) {
  return prisma.adminAuditLog.create({
    data: {
      adminAccountId: params.adminAccountId,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      metadata: (params.metadata as object) || undefined,
      ipAddress: params.ipAddress || null,
      userAgent: params.userAgent || null,
    },
  });
}
