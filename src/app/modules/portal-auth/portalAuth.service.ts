import bcrypt from "bcryptjs";
import httpStatus from "http-status";
import { Secret } from "jsonwebtoken";
import {
  AdminAccountStatus,
  SellerMembershipRole,
  SellerMembershipStatus,
  StoreStatus,
  UserRole,
  UserStatus,
} from "@prisma/client";
import config from "../../../config";
import ApiError from "../../errors/ApiError";
import { jwtHelper } from "../../helper/jwtHelper";
import { prisma } from "../../shared/prisma";
import emailSender from "../auth/emailSender";
import {
  PORTAL_CONFIG,
  generateNumericOtp,
  generateOpaqueToken,
  hashToken,
  resolveSellerPermissions,
  signPortalTokens,
  writeAdminAuditLog,
} from "../../shared/portalAuth";

interface ClientMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "store"
  );
}

// ─── CUSTOMER PORTAL ──────────────────────────────────────────────────────────

export const customerLogin = async (
  payload: { email: string; password: string },
  meta: ClientMeta
) => {
  const identifier = payload.email.trim();
  let searchEmail = identifier.toLowerCase();

  const cleanPhone = identifier.replace(/\D/g, "");
  if (cleanPhone.length >= 10 && !identifier.includes("@")) {
    const customer = await prisma.customer.findFirst({
      where: { contactNumber: { contains: cleanPhone } },
    });
    if (customer) {
      searchEmail = customer.email;
    }
  }

  const user = await prisma.user.findUnique({ where: { email: searchEmail } });
  if (!user) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid email, phone number, or password.");
  }

  // Never allow Admin credentials to authenticate through Customer Portal
  if (user.role === UserRole.ADMIN) {
    throw new ApiError(
      httpStatus.FORBIDDEN,
      "Administrator accounts must sign in through the Admin Console."
    );
  }

  if (user.status !== UserStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Your account is blocked. Contact support.");
  }

  const valid = await bcrypt.compare(payload.password, user.password);
  if (!valid) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid email, phone number, or password.");
  }

  const sessionId = generateOpaqueToken(16);
  const { accessToken, refreshToken } = signPortalTokens("customer", {
    portal: "customer",
    sid: sessionId,
    userId: user.id,
    email: user.email,
    role: UserRole.CUSTOMER,
  });

  await prisma.customerSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      refreshTokenHash: hashToken(refreshToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + PORTAL_CONFIG.customer.refreshMaxAgeMs),
    },
  });

  // Ensure CustomerProfile exists for existing customers
  await prisma.customerProfile.upsert({
    where: { userId: user.id },
    update: {},
    create: {
      userId: user.id,
      displayName: user.name || user.email.split("@")[0],
    },
  });

  return {
    accessToken,
    refreshToken,
    sessionId,
    user: { id: user.id, email: user.email, name: user.name, role: UserRole.CUSTOMER },
  };
};

export const customerRefresh = async (rawRefreshToken: string) => {
  const decoded = jwtHelper.verifyToken(
    rawRefreshToken,
    config.jwt.refresh_token_secret as Secret,
    PORTAL_CONFIG.customer.audience
  );

  if (!decoded.sid || !decoded.userId) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid customer refresh token.");
  }

  const session = await prisma.customerSession.findUnique({ where: { id: decoded.sid } });
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    session.refreshTokenHash !== hashToken(rawRefreshToken)
  ) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Customer session expired or revoked.");
  }

  const user = await prisma.user.findUnique({ where: { id: decoded.userId } });
  if (!user || user.status !== UserStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Customer account is inactive.");
  }

  const { accessToken, refreshToken } = signPortalTokens("customer", {
    portal: "customer",
    sid: session.id,
    userId: user.id,
    email: user.email,
    role: UserRole.CUSTOMER,
  });

  await prisma.customerSession.update({
    where: { id: session.id },
    data: {
      refreshTokenHash: hashToken(refreshToken),
      lastActiveAt: new Date(),
    },
  });

  return { accessToken, refreshToken };
};

export const revokeCustomerSession = async (sessionId: string, userId?: string) => {
  const where = userId ? { id: sessionId, userId } : { id: sessionId };
  await prisma.customerSession.updateMany({
    where,
    data: { revokedAt: new Date() },
  });
};

// ─── SELLER CENTER PORTAL ─────────────────────────────────────────────────────

export const sellerLogin = async (
  payload: { email: string; password: string; storeId?: string },
  meta: ClientMeta
) => {
  const email = payload.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid Seller Center credentials.");
  }

  if (user.role === UserRole.ADMIN) {
    throw new ApiError(
      httpStatus.FORBIDDEN,
      "Administrator accounts cannot sign in to Seller Center."
    );
  }

  if (user.status !== UserStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Your account is blocked.");
  }

  const valid = await bcrypt.compare(payload.password, user.password);
  if (!valid) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid Seller Center credentials.");
  }

  // Must have at least one active SellerMembership (never allow plain customers in!)
  const memberships = await prisma.sellerMembership.findMany({
    where: {
      userId: user.id,
      status: SellerMembershipStatus.ACTIVE,
      store: { isDeleted: false },
    },
    include: { store: true },
    orderBy: { createdAt: "asc" },
  });

  if (memberships.length === 0) {
    throw new ApiError(
      httpStatus.FORBIDDEN,
      "No seller store membership found for this account. Apply to become a seller first."
    );
  }

  const activeMembership = payload.storeId
    ? memberships.find((m) => m.storeId === payload.storeId)
    : memberships[0];

  if (!activeMembership) {
    throw new ApiError(
      httpStatus.FORBIDDEN,
      "You are not a member of the requested store."
    );
  }

  const sessionId = generateOpaqueToken(16);
  const { accessToken, refreshToken } = signPortalTokens("seller", {
    portal: "seller",
    sid: sessionId,
    userId: user.id,
    email: user.email,
    storeId: activeMembership.storeId,
    membershipRole: activeMembership.role,
  });

  await prisma.sellerSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      activeStoreId: activeMembership.storeId,
      refreshTokenHash: hashToken(refreshToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + PORTAL_CONFIG.seller.refreshMaxAgeMs),
    },
  });

  return {
    accessToken,
    refreshToken,
    sessionId,
    user: { id: user.id, email: user.email, name: user.name },
    activeStore: {
      id: activeMembership.store.id,
      name: activeMembership.store.name,
      slug: activeMembership.store.slug,
      status: activeMembership.store.status,
      role: activeMembership.role,
      permissions: resolveSellerPermissions(
        activeMembership.role,
        activeMembership.permissions
      ),
    },
    stores: memberships.map((m) => ({
      id: m.store.id,
      name: m.store.name,
      slug: m.store.slug,
      status: m.store.status,
      role: m.role,
    })),
  };
};

export const applyForSellerStore = async (
  userId: string,
  payload: {
    storeName: string;
    storeDescription?: string;
    contactNumber: string;
    address?: string;
    legalName?: string;
  }
) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status !== UserStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Active marketplace identity required.");
  }
  if (user.role === UserRole.ADMIN) {
    throw new ApiError(httpStatus.FORBIDDEN, "Admin accounts cannot apply as sellers.");
  }

  const cleanPhone = payload.contactNumber.replace(/\D/g, "");
  const legalName = payload.legalName?.trim() || user.name || user.email.split("@")[0];

  const result = await prisma.$transaction(async (tx) => {
    await tx.sellerProfile.upsert({
      where: { userId: user.id },
      update: { legalName, phone: cleanPhone },
      create: {
        userId: user.id,
        legalName,
        businessEmail: user.email,
        phone: cleanPhone,
      },
    });

    // Create/reuse legacy Seller row so existing Product/Order/Payout relations stay intact
    let legacySeller = await tx.seller.findUnique({ where: { email: user.email } });
    if (!legacySeller) {
      legacySeller = await tx.seller.create({
        data: {
          name: legalName,
          email: user.email,
          storeName: payload.storeName.trim(),
          storeDescription: payload.storeDescription?.trim() || null,
          contactNumber: cleanPhone,
          address: payload.address?.trim() || null,
          isApproved: false,
        },
      });
    }

    const existingStore = await tx.store.findUnique({
      where: { legacySellerId: legacySeller.id },
    });
    if (existingStore) {
      return existingStore;
    }

    const baseSlug = slugify(payload.storeName);
    const slugMatch = await tx.store.findUnique({ where: { slug: baseSlug } });
    const slug = slugMatch ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

    const store = await tx.store.create({
      data: {
        name: payload.storeName.trim(),
        slug,
        description: payload.storeDescription?.trim() || null,
        status: StoreStatus.PENDING,
        legacySellerId: legacySeller.id,
        legacySellerEmail: legacySeller.email,
      },
    });

    await tx.sellerMembership.create({
      data: {
        userId: user.id,
        storeId: store.id,
        role: SellerMembershipRole.OWNER,
        status: SellerMembershipStatus.ACTIVE,
        permissions: ["*"],
      },
    });

    return store;
  });

  return result;
};

export const inviteSellerEmployee = async (
  invitedByUserId: string,
  storeId: string,
  payload: {
    email: string;
    name: string;
    password: string;
    role: SellerMembershipRole;
    permissions?: string[];
  }
) => {
  if (payload.role === SellerMembershipRole.OWNER) {
    throw new ApiError(httpStatus.BAD_REQUEST, "Cannot invite a second OWNER.");
  }

  const email = payload.email.trim().toLowerCase();
  const hashedPassword = await bcrypt.hash(payload.password, Number(config.salt_round));

  const membership = await prisma.$transaction(async (tx) => {
    let employee = await tx.user.findUnique({ where: { email } });
    if (!employee) {
      employee = await tx.user.create({
        data: {
          email,
          name: payload.name.trim(),
          password: hashedPassword,
          role: UserRole.SELLER,
          status: UserStatus.ACTIVE,
        },
      });
    } else if (employee.role === UserRole.ADMIN) {
      throw new ApiError(httpStatus.FORBIDDEN, "Cannot add an Admin account to a seller store.");
    }

    await tx.sellerProfile.upsert({
      where: { userId: employee.id },
      update: {},
      create: {
        userId: employee.id,
        legalName: payload.name.trim(),
        businessEmail: email,
      },
    });

    return tx.sellerMembership.upsert({
      where: { userId_storeId: { userId: employee.id, storeId } },
      update: {
        role: payload.role,
        status: SellerMembershipStatus.ACTIVE,
        permissions: payload.permissions || [],
        invitedByUserId,
      },
      create: {
        userId: employee.id,
        storeId,
        role: payload.role,
        status: SellerMembershipStatus.ACTIVE,
        permissions: payload.permissions || [],
        invitedByUserId,
      },
      include: {
        user: { select: { id: true, email: true, name: true } },
      },
    });
  });

  return membership;
};

export const sendSellerMfaCode = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiError(httpStatus.NOT_FOUND, "Seller user not found.");
  const otp = generateNumericOtp(6);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  await prisma.emailVerification.upsert({
    where: { email: `seller-mfa:${user.email}` },
    update: { otp: hashToken(otp), expiresAt, verifiedAt: null },
    create: { email: `seller-mfa:${user.email}`, otp: hashToken(otp), expiresAt },
  });

  await emailSender(
    user.email,
    `<p>Your Cabro Seller Center step-up verification code is <strong>${otp}</strong>. It expires in 10 minutes.</p>`,
    "Cabro Seller Center MFA Code"
  ).catch(() => {});

  return {
    sent: true,
    ...(config.node_env !== "production" ? { devOtp: otp } : {}),
  };
};

export const verifySellerMfaCode = async (userId: string, sessionId: string, otp: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new ApiError(httpStatus.NOT_FOUND, "Seller user not found.");

  const record = await prisma.emailVerification.findUnique({
    where: { email: `seller-mfa:${user.email}` },
  });

  if (!record || record.expiresAt <= new Date() || record.otp !== hashToken(otp.trim())) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid or expired MFA code.");
  }

  await prisma.sellerSession.update({
    where: { id: sessionId },
    data: { mfaVerifiedAt: new Date() },
  });

  await prisma.emailVerification.delete({ where: { id: record.id } }).catch(() => {});
  return { mfaVerified: true };
};

export const sellerRefresh = async (rawRefreshToken: string) => {
  const decoded = jwtHelper.verifyToken(
    rawRefreshToken,
    config.jwt.refresh_token_secret as Secret,
    PORTAL_CONFIG.seller.audience
  );

  if (!decoded.sid || !decoded.userId) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid seller refresh token.");
  }

  const session = await prisma.sellerSession.findUnique({ where: { id: decoded.sid } });
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    session.refreshTokenHash !== hashToken(rawRefreshToken)
  ) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Seller session expired or revoked.");
  }

  const { accessToken, refreshToken } = signPortalTokens("seller", {
    portal: "seller",
    sid: session.id,
    userId: session.userId,
    email: decoded.email,
    storeId: session.activeStoreId,
    membershipRole: decoded.membershipRole,
  });

  await prisma.sellerSession.update({
    where: { id: session.id },
    data: { refreshTokenHash: hashToken(refreshToken), lastActiveAt: new Date() },
  });

  return { accessToken, refreshToken };
};

export const revokeSellerSession = async (sessionId: string, userId?: string) => {
  const where = userId ? { id: sessionId, userId } : { id: sessionId };
  await prisma.sellerSession.updateMany({
    where,
    data: { revokedAt: new Date() },
  });
};

// ─── ADMIN CONSOLE PORTAL ─────────────────────────────────────────────────────

export const adminLoginStart = async (
  payload: { email: string; password: string },
  meta: ClientMeta
) => {
  const email = payload.email.trim().toLowerCase();
  const admin = await prisma.adminAccount.findUnique({
    where: { email },
    include: { role: true },
  });

  if (!admin || !admin.passwordHash) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid administrator credentials.");
  }

  if (admin.status !== AdminAccountStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Administrator account is not active.");
  }

  const valid = await bcrypt.compare(payload.password, admin.passwordHash);
  if (!valid) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid administrator credentials.");
  }

  // Mandatory MFA challenge
  const otp = generateNumericOtp(6);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

  await prisma.adminAccount.update({
    where: { id: admin.id },
    data: {
      mfaEmailCodeHash: hashToken(otp),
      mfaEmailCodeExpiresAt: expiresAt,
    },
  });

  await emailSender(
    admin.email,
    `<p>Your Cabro Admin Console MFA verification code is <strong>${otp}</strong>. It expires in 5 minutes.</p>`,
    "Cabro Admin Console MFA Code"
  ).catch(() => {});

  const challengeToken = jwtHelper.generateToken(
    { portal: "admin-mfa", adminAccountId: admin.id, email: admin.email },
    config.jwt.jwt_secret as Secret,
    "5m",
    PORTAL_CONFIG.admin.audience
  );

  await writeAdminAuditLog({
    adminAccountId: admin.id,
    action: "ADMIN_LOGIN_MFA_CHALLENGE",
    targetType: "AdminAccount",
    targetId: admin.id,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });

  return {
    mfaRequired: true,
    challengeToken,
    ...(config.node_env !== "production" ? { devOtp: otp } : {}),
  };
};

export const adminLoginVerifyMfa = async (
  payload: { challengeToken: string; otp: string },
  meta: ClientMeta
) => {
  let decoded;
  try {
    decoded = jwtHelper.verifyToken(
      payload.challengeToken,
      config.jwt.jwt_secret as Secret,
      PORTAL_CONFIG.admin.audience
    );
  } catch {
    throw new ApiError(httpStatus.UNAUTHORIZED, "MFA challenge expired or invalid.");
  }

  if (decoded.portal !== "admin-mfa" || !decoded.adminAccountId) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid MFA challenge token.");
  }

  const admin = await prisma.adminAccount.findUnique({
    where: { id: decoded.adminAccountId },
    include: {
      role: {
        include: {
          permissions: { include: { permission: true } },
        },
      },
    },
  });

  if (!admin || admin.status !== AdminAccountStatus.ACTIVE) {
    throw new ApiError(httpStatus.FORBIDDEN, "Administrator account is not active.");
  }

  if (
    !admin.mfaEmailCodeHash ||
    !admin.mfaEmailCodeExpiresAt ||
    admin.mfaEmailCodeExpiresAt <= new Date() ||
    admin.mfaEmailCodeHash !== hashToken(payload.otp.trim())
  ) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid or expired MFA verification code.");
  }

  const sessionId = generateOpaqueToken(16);
  const now = new Date();
  const { accessToken, refreshToken } = signPortalTokens("admin", {
    portal: "admin",
    sid: sessionId,
    adminAccountId: admin.id,
    email: admin.email,
    roleName: admin.role.name,
  });

  await prisma.$transaction([
    prisma.adminAccount.update({
      where: { id: admin.id },
      data: {
        mfaEmailCodeHash: null,
        mfaEmailCodeExpiresAt: null,
        lastLoginAt: now,
      },
    }),
    prisma.adminSession.create({
      data: {
        id: sessionId,
        adminAccountId: admin.id,
        refreshTokenHash: hashToken(refreshToken),
        mfaVerifiedAt: now,
        reauthVerifiedAt: now,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        expiresAt: new Date(Date.now() + PORTAL_CONFIG.admin.refreshMaxAgeMs),
      },
    }),
  ]);

  await writeAdminAuditLog({
    adminAccountId: admin.id,
    action: "ADMIN_LOGIN_SUCCESS",
    targetType: "AdminSession",
    targetId: sessionId,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });

  return {
    accessToken,
    refreshToken,
    sessionId,
    admin: {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role.name,
      permissions: admin.role.permissions.map((p) => p.permission.key),
    },
  };
};

export const adminReauthenticate = async (
  adminAccountId: string,
  sessionId: string,
  password: string,
  meta: ClientMeta
) => {
  const admin = await prisma.adminAccount.findUnique({ where: { id: adminAccountId } });
  if (!admin || !admin.passwordHash) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Administrator account not found.");
  }

  const valid = await bcrypt.compare(password, admin.passwordHash);
  if (!valid) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid password for reauthentication.");
  }

  await prisma.adminSession.update({
    where: { id: sessionId },
    data: { reauthVerifiedAt: new Date() },
  });

  await writeAdminAuditLog({
    adminAccountId,
    action: "ADMIN_REAUTH_SUCCESS",
    targetType: "AdminSession",
    targetId: sessionId,
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });

  return { reauthenticated: true };
};

export const inviteAdminAccount = async (
  invitedById: string,
  payload: { email: string; name: string; roleName: string },
  meta: ClientMeta
) => {
  const email = payload.email.trim().toLowerCase();
  const existing = await prisma.adminAccount.findUnique({ where: { email } });
  if (existing) {
    throw new ApiError(httpStatus.CONFLICT, "An AdminAccount with this email already exists.");
  }

  const role = await prisma.adminRole.findUnique({ where: { name: payload.roleName } });
  if (!role) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Unknown admin role: ${payload.roleName}`);
  }

  const rawInviteToken = generateOpaqueToken(24);
  const created = await prisma.adminAccount.create({
    data: {
      email,
      name: payload.name.trim(),
      roleId: role.id,
      status: AdminAccountStatus.INVITED,
      mfaEnabled: true,
      inviteTokenHash: hashToken(rawInviteToken),
      inviteExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      invitedById,
    },
    include: { role: true },
  });

  await writeAdminAuditLog({
    adminAccountId: invitedById,
    action: "ADMIN_INVITED",
    targetType: "AdminAccount",
    targetId: created.id,
    metadata: { email: created.email, role: role.name },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });

  return {
    adminAccount: {
      id: created.id,
      email: created.email,
      name: created.name,
      role: created.role.name,
      status: created.status,
    },
    inviteToken: rawInviteToken,
  };
};

export const acceptAdminInvite = async (payload: {
  inviteToken: string;
  password: string;
}) => {
  if (!payload.password || payload.password.length < 8) {
    throw new ApiError(httpStatus.BAD_REQUEST, "Admin password must be at least 8 characters.");
  }

  const admin = await prisma.adminAccount.findUnique({
    where: { inviteTokenHash: hashToken(payload.inviteToken.trim()) },
  });

  if (!admin || !admin.inviteExpiresAt || admin.inviteExpiresAt <= new Date()) {
    throw new ApiError(httpStatus.BAD_REQUEST, "Invalid or expired admin invitation token.");
  }

  const passwordHash = await bcrypt.hash(payload.password, Number(config.salt_round));
  const updated = await prisma.adminAccount.update({
    where: { id: admin.id },
    data: {
      passwordHash,
      status: AdminAccountStatus.ACTIVE,
      inviteTokenHash: null,
      inviteExpiresAt: null,
    },
    include: { role: true },
  });

  return {
    id: updated.id,
    email: updated.email,
    name: updated.name,
    role: updated.role.name,
    status: updated.status,
  };
};

export const adminApproveStore = async (
  adminAccountId: string,
  storeId: string,
  approved: boolean,
  meta: ClientMeta
) => {
  const store = await prisma.store.findUnique({ where: { id: storeId } });
  if (!store) throw new ApiError(httpStatus.NOT_FOUND, "Store not found.");

  const nextStatus = approved ? StoreStatus.APPROVED : StoreStatus.REJECTED;
  const updated = await prisma.$transaction(async (tx) => {
    const updatedStore = await tx.store.update({
      where: { id: storeId },
      data: { status: nextStatus },
    });

    if (store.legacySellerId) {
      await tx.seller.update({
        where: { id: store.legacySellerId },
        data: { isApproved: approved },
      });
    }

    return updatedStore;
  });

  await writeAdminAuditLog({
    adminAccountId,
    action: approved ? "STORE_APPROVED" : "STORE_REJECTED",
    targetType: "Store",
    targetId: storeId,
    metadata: { storeName: store.name, status: nextStatus },
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
  });

  return updated;
};

export const adminRefresh = async (rawRefreshToken: string) => {
  const decoded = jwtHelper.verifyToken(
    rawRefreshToken,
    config.jwt.refresh_token_secret as Secret,
    PORTAL_CONFIG.admin.audience
  );

  if (!decoded.sid || !decoded.adminAccountId) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Invalid admin refresh token.");
  }

  const session = await prisma.adminSession.findUnique({ where: { id: decoded.sid } });
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    !session.mfaVerifiedAt ||
    session.refreshTokenHash !== hashToken(rawRefreshToken)
  ) {
    throw new ApiError(httpStatus.UNAUTHORIZED, "Admin session expired or revoked.");
  }

  const { accessToken, refreshToken } = signPortalTokens("admin", {
    portal: "admin",
    sid: session.id,
    adminAccountId: session.adminAccountId,
    email: decoded.email,
    roleName: decoded.roleName,
  });

  await prisma.adminSession.update({
    where: { id: session.id },
    data: { refreshTokenHash: hashToken(refreshToken), lastActiveAt: new Date() },
  });

  return { accessToken, refreshToken };
};

export const revokeAdminSession = async (
  sessionId: string,
  adminAccountId?: string,
  meta?: ClientMeta
) => {
  const where = adminAccountId ? { id: sessionId, adminAccountId } : { id: sessionId };
  await prisma.adminSession.updateMany({
    where,
    data: { revokedAt: new Date() },
  });

  if (adminAccountId) {
    await writeAdminAuditLog({
      adminAccountId,
      action: "ADMIN_SESSION_REVOKED",
      targetType: "AdminSession",
      targetId: sessionId,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    }).catch(() => {});
  }
};

/**
 * Revokes every admin session except the one currently in use, so an operator
 * can "sign out all other devices" without killing their own session. Returns
 * the number of sessions revoked.
 */
export const revokeOtherAdminSessions = async (
  adminAccountId: string,
  currentSessionId: string,
  meta?: ClientMeta
) => {
  const result = await prisma.adminSession.updateMany({
    where: { adminAccountId, id: { not: currentSessionId }, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  await writeAdminAuditLog({
    adminAccountId,
    action: "ADMIN_SESSIONS_REVOKED_OTHERS",
    targetType: "AdminAccount",
    targetId: adminAccountId,
    metadata: { count: result.count },
    ipAddress: meta?.ipAddress,
    userAgent: meta?.userAgent,
  }).catch(() => {});

  return { revoked: result.count };
};
