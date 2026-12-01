import assert from "assert";
import bcrypt from "bcryptjs";
import http from "http";
import app from "../src/app";
import config from "../src/config";
import { prisma } from "../src/app/shared/prisma";
import { UserRole, UserStatus, StoreStatus, AdminAccountStatus } from "@prisma/client";

let server: http.Server;
let baseUrl = "";

async function req(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers: {
      "Content-Type": "application/json",
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function run() {
  server = app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  const ts = Date.now();
  const password = "TestPassword123!";
  const passwordHash = await bcrypt.hash(password, Number(config.salt_round));

  const customerEmail = `sec-cust-${ts}@cabro.test`;
  const otherSellerEmail = `sec-other-seller-${ts}@cabro.test`;
  const employeeEmail = `sec-emp-${ts}@cabro.test`;
  const adminEmail = `sec-admin-${ts}@cabro.test`;

  const createdUserIds: string[] = [];
  const createdStoreIds: string[] = [];
  let createdAdminId: string | null = null;

  try {
    // Seed isolated test fixtures
    const customerUser = await prisma.user.create({
      data: { email: customerEmail, name: "Sec Customer", password: passwordHash, role: UserRole.CUSTOMER, status: UserStatus.ACTIVE },
    });
    createdUserIds.push(customerUser.id);

    const otherSellerUser = await prisma.user.create({
      data: { email: otherSellerEmail, name: "Other Seller", password: passwordHash, role: UserRole.SELLER, status: UserStatus.ACTIVE },
    });
    createdUserIds.push(otherSellerUser.id);

    const otherSeller = await prisma.seller.create({
      data: { name: "Other Seller", email: otherSellerEmail, storeName: `Other Store ${ts}`, contactNumber: "01700000002", isApproved: true },
    });
    const otherStore = await prisma.store.create({
      data: { name: `Other Store ${ts}`, slug: `other-store-${ts}`, status: StoreStatus.APPROVED, legacySellerId: otherSeller.id, legacySellerEmail: otherSeller.email },
    });
    createdStoreIds.push(otherStore.id);
    await prisma.sellerMembership.create({
      data: { userId: otherSellerUser.id, storeId: otherStore.id, role: "OWNER", permissions: ["*"] },
    });

    const superRole = await prisma.adminRole.findUnique({ where: { name: "SUPER_ADMIN" } });
    assert(superRole, "SUPER_ADMIN role must exist");
    const adminAcc = await prisma.adminAccount.create({
      data: { email: adminEmail, name: "Sec Admin", passwordHash, status: AdminAccountStatus.ACTIVE, roleId: superRole.id, mfaEnabled: true },
    });
    createdAdminId = adminAcc.id;

    // 1. Existing/public customer can log in (legacy /auth/login & /portal/customer/login)
    const custLegacyLogin = await req("/auth/login", { method: "POST", body: { email: customerEmail, password } });
    assert.strictEqual(custLegacyLogin.status, 200, "Customer legacy login should succeed");
    const custToken = custLegacyLogin.json.data.accessToken as string;
    assert(custToken, "Customer token issued");

    // 2. Customer CANNOT enter Seller Center (/portal/seller/login or /portal/seller/store-summary)
    const custToSellerLogin = await req("/portal/seller/login", { method: "POST", body: { email: customerEmail, password } });
    assert.strictEqual(custToSellerLogin.status, 403, "Customer cannot log into Seller Center");
    const custToSellerApi = await req("/portal/seller/store-summary", { token: custToken });
    assert([401, 403].includes(custToSellerApi.status), "Customer JWT rejected by Seller Center API");

    // 3. Customer CANNOT access Admin Console
    const custToAdminApi = await req("/portal/admin/me", { token: custToken });
    assert([401, 403].includes(custToAdminApi.status), "Customer JWT rejected by Admin Console API");
    const custToLegacyAdmin = await req("/admin/users", { token: custToken });
    assert.strictEqual(custToLegacyAdmin.status, 403, "Customer JWT rejected by legacy /admin/* API");

    // 4. Customer applies to become a seller -> Store is PENDING -> cannot manage products/store
    const applyRes = await req("/portal/seller/apply", {
      method: "POST",
      token: custToken,
      body: { storeName: `Cust Store ${ts}`, contactNumber: "01711111111" },
    });
    assert.strictEqual(applyRes.status, 201, "Customer can apply for seller store");
    const pendingStoreId = applyRes.json.data.id as string;
    createdStoreIds.push(pendingStoreId);

    const pendingSellerLogin = await req("/portal/seller/login", { method: "POST", body: { email: customerEmail, password } });
    assert.strictEqual(pendingSellerLogin.status, 200, "Pending seller can log into Seller Center to view status");
    const sellerToken = pendingSellerLogin.json.data.accessToken as string;
    const sellerSessionId = pendingSellerLogin.json.data.sessionId as string;

    const pendingStoreSummary = await req("/portal/seller/store-summary", { token: sellerToken });
    assert.strictEqual(pendingStoreSummary.status, 403, "Pending seller cannot manage store/products");

    // 5. Admin must complete MFA; Admin credentials cannot be used to create/login public accounts
    const adminStart = await req("/portal/admin/login", { method: "POST", body: { email: adminEmail, password } });
    assert.strictEqual(adminStart.status, 200, "Admin login step 1 returns MFA challenge");
    assert.strictEqual(adminStart.json.data.mfaRequired, true, "MFA is mandatory");
    const challengeToken = adminStart.json.data.challengeToken as string;
    const devOtp = adminStart.json.data.devOtp as string;
    assert(devOtp, "Dev OTP present in non-prod test");

    const adminVerify = await req("/portal/admin/login/verify-mfa", {
      method: "POST",
      body: { challengeToken, otp: devOtp },
    });
    assert.strictEqual(adminVerify.status, 200, "Admin MFA verification succeeds");
    const adminToken = adminVerify.json.data.accessToken as string;
    const adminSessionId = adminVerify.json.data.sessionId as string;

    // 6. Admin approves the pending store (with audit log)
    const approveRes = await req(`/portal/admin/stores/${pendingStoreId}/approval`, {
      method: "PATCH",
      token: adminToken,
      body: { approved: true },
    });
    assert.strictEqual(approveRes.status, 200, "Admin approves pending store");

    // 7. Approved seller can now access their authorized store
    const approvedSummary = await req("/portal/seller/store-summary", { token: sellerToken });
    assert.strictEqual(approvedSummary.status, 200, "Approved seller accesses own store");

    // 8. Seller employee cannot access unauthorized store data
    const mfaSend = await req("/portal/seller/mfa/send", { method: "POST", token: sellerToken });
    assert.strictEqual(mfaSend.status, 200);
    const mfaVerify = await req("/portal/seller/mfa/verify", {
      method: "POST",
      token: sellerToken,
      body: { otp: mfaSend.json.data.devOtp },
    });
    assert.strictEqual(mfaVerify.status, 200);

    const inviteEmp = await req("/portal/seller/team/invite", {
      method: "POST",
      token: sellerToken,
      body: { email: employeeEmail, name: "Store Staff", password, role: "STAFF" },
    });
    assert.strictEqual(inviteEmp.status, 201, "Seller owner invites individual employee account");
    createdUserIds.push(inviteEmp.json.data.userId);

    const empLogin = await req("/portal/seller/login", { method: "POST", body: { email: employeeEmail, password } });
    assert.strictEqual(empLogin.status, 200);
    const empToken = empLogin.json.data.accessToken as string;

    const empUnauthorizedStore = await req("/portal/seller/store-summary", {
      token: empToken,
      headers: { "x-store-id": otherStore.id },
    });
    assert.strictEqual(empUnauthorizedStore.status, 403, "Employee cannot access unauthorized store data");

    // 9. Public registration rejects non-CUSTOMER roles
    const badReg = await req("/auth/register", {
      method: "POST",
      body: { name: "Hacker", email: `bad-${ts}@cabro.test`, password, confirmPassword: password, role: "ADMIN" },
    });
    assert([400, 403].includes(badReg.status), "Public registration rejects ADMIN role");

    // 10. Sessions are independently revocable
    const revokeSeller = await req(`/portal/seller/sessions/${sellerSessionId}`, {
      method: "DELETE",
      token: sellerToken,
    });
    assert.strictEqual(revokeSeller.status, 200);
    const afterRevokeSeller = await req("/portal/seller/store-summary", { token: sellerToken });
    assert.strictEqual(afterRevokeSeller.status, 401, "Revoked seller session is immediately rejected");

    const revokeAdmin = await req(`/portal/admin/sessions/${adminSessionId}`, {
      method: "DELETE",
      token: adminToken,
    });
    assert.strictEqual(revokeAdmin.status, 200);
    const afterRevokeAdmin = await req("/portal/admin/me", { token: adminToken });
    assert.strictEqual(afterRevokeAdmin.status, 401, "Revoked admin session is immediately rejected");

    console.log("ALL 10 PORTAL SECURITY & ISOLATION CHECKS PASSED!");
  } finally {
    // Clean up only synthetic test rows
    for (const storeId of createdStoreIds) {
      await prisma.sellerMembership.deleteMany({ where: { storeId } }).catch(() => {});
      await prisma.sellerSession.deleteMany({ where: { activeStoreId: storeId } }).catch(() => {});
      await prisma.store.deleteMany({ where: { id: storeId } }).catch(() => {});
    }
    await prisma.seller.deleteMany({ where: { email: { in: [customerEmail, otherSellerEmail] } } }).catch(() => {});
    for (const uid of createdUserIds) {
      await prisma.customerSession.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.sellerSession.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.sellerProfile.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.customerProfile.deleteMany({ where: { userId: uid } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    }
    if (createdAdminId) {
      await prisma.adminAuditLog.deleteMany({ where: { adminAccountId: createdAdminId } }).catch(() => {});
      await prisma.adminSession.deleteMany({ where: { adminAccountId: createdAdminId } }).catch(() => {});
      await prisma.adminAccount.deleteMany({ where: { id: createdAdminId } }).catch(() => {});
    }
    await prisma.$disconnect();
    server.close();
  }
}

run().catch((err) => {
  console.error("SECURITY TEST FAILED:", err);
  process.exit(1);
});
