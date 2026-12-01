import express from "express";
import {
  requireAdminPortal,
  requireCustomerPortal,
  requireSellerPortal,
} from "../../middlewares/portalAuth.middleware";
import * as PortalAuthController from "./portalAuth.controller";
import { authRateLimiter } from "../../middlewares/rateLimiter";

const router = express.Router();

// ─── Customer Portal (/api/v1/portal/customer/*) ─────────────────────────────
router.post("/customer/login", authRateLimiter, PortalAuthController.customerLogin);
router.post("/customer/refresh", PortalAuthController.customerRefresh);
router.post("/customer/logout", requireCustomerPortal, PortalAuthController.customerLogout);
router.get("/customer/sessions", requireCustomerPortal, PortalAuthController.customerSessions);
router.delete(
  "/customer/sessions/:sessionId",
  requireCustomerPortal,
  PortalAuthController.revokeCustomerSession
);

// ─── Seller Center Portal (/api/v1/portal/seller/*) ──────────────────────────
router.post("/seller/login", authRateLimiter, PortalAuthController.sellerLogin);
router.post("/seller/refresh", PortalAuthController.sellerRefresh);
router.post("/seller/apply", requireCustomerPortal, PortalAuthController.sellerApply);
router.get(
  "/seller/application-status",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.sellerApplicationStatus
);
router.get(
  "/seller/store-summary",
  requireSellerPortal({ requireApprovedStore: true, permissions: ["store.read"] }),
  PortalAuthController.sellerStoreSummary
);
router.get(
  "/seller/team",
  requireSellerPortal({ requireApprovedStore: true, permissions: ["store.read"] }),
  PortalAuthController.sellerTeamList
);
router.post(
  "/seller/team/invite",
  requireSellerPortal({ requireApprovedStore: true, requireMfa: true, permissions: ["*"] }),
  PortalAuthController.sellerTeamInvite
);
router.post(
  "/seller/mfa/send",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.sellerMfaSend
);
router.post(
  "/seller/mfa/verify",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.sellerMfaVerify
);
router.post(
  "/seller/logout",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.sellerLogout
);
router.get(
  "/seller/sessions",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.sellerSessions
);
router.delete(
  "/seller/sessions/:sessionId",
  requireSellerPortal({ requireApprovedStore: false }),
  PortalAuthController.revokeSellerSession
);

// ─── Admin Console Portal (/api/v1/portal/admin/*) ───────────────────────────
router.post("/admin/login", authRateLimiter, PortalAuthController.adminLoginStart);
router.post("/admin/login/verify-mfa", authRateLimiter, PortalAuthController.adminLoginVerifyMfa);
router.post("/admin/accept-invite", authRateLimiter, PortalAuthController.adminAcceptInvite);
router.post("/admin/refresh", PortalAuthController.adminRefresh);

router.get("/admin/me", requireAdminPortal(), PortalAuthController.adminMe);
router.post("/admin/reauth", requireAdminPortal(), PortalAuthController.adminReauth);
router.post("/admin/logout", requireAdminPortal(), PortalAuthController.adminLogout);
router.get("/admin/sessions", requireAdminPortal(), PortalAuthController.adminSessions);
router.post(
  "/admin/sessions/revoke-others",
  requireAdminPortal(),
  PortalAuthController.adminRevokeOtherSessions
);
router.delete(
  "/admin/sessions/:sessionId",
  requireAdminPortal(),
  PortalAuthController.revokeAdminSession
);
router.post(
  "/admin/invite",
  requireAdminPortal({ permissions: ["admins.invite"], requireReauth: true }),
  PortalAuthController.adminInvite
);
router.patch(
  "/admin/stores/:storeId/approval",
  requireAdminPortal({ permissions: ["sellers.approve"], requireReauth: true }),
  PortalAuthController.adminApproveStore
);
router.get(
  "/admin/audit-logs",
  requireAdminPortal({ permissions: ["audit.read"] }),
  PortalAuthController.adminAuditLogs
);
router.get(
  "/admin/permissions",
  requireAdminPortal({ permissions: ["permissions.manage"] }),
  PortalAuthController.adminPermissionsList
);

export const portalAuthRoutes = router;
