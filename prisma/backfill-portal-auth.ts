import { PrismaClient, StoreStatus, SellerMembershipRole, SellerMembershipStatus, AdminAccountStatus } from "@prisma/client";

const prisma = new PrismaClient();

const ADMIN_PERMISSIONS = [
  { key: "users.read", module: "users", description: "View marketplace users" },
  { key: "users.manage", module: "users", description: "Block, unblock, or update users" },
  { key: "sellers.read", module: "sellers", description: "View sellers and applications" },
  { key: "sellers.approve", module: "sellers", description: "Approve or reject seller applications and products" },
  { key: "categories.manage", module: "categories", description: "Create and edit categories and brands" },
  { key: "orders.read", module: "orders", description: "View marketplace orders" },
  { key: "orders.manage", module: "orders", description: "Update or refund marketplace orders" },
  { key: "finance.read", module: "finance", description: "View platform finance and transactions" },
  { key: "finance.payouts", module: "finance", description: "Approve and process seller payouts and withdrawals" },
  { key: "disputes.read", module: "disputes", description: "View customer/seller disputes" },
  { key: "disputes.resolve", module: "disputes", description: "Resolve or close disputes" },
  { key: "permissions.manage", module: "permissions", description: "Manage admin roles, permissions, and invitations" },
  { key: "audit.read", module: "audit", description: "View admin audit logs" },
  { key: "settings.manage", module: "settings", description: "Update platform settings and site config" },
  { key: "admins.invite", module: "admins", description: "Invite new administrator accounts" },
];

const ROLE_PERMISSION_MAP: Record<string, string[]> = {
  SUPER_ADMIN: ADMIN_PERMISSIONS.map((p) => p.key),
  FINANCE: ["finance.read", "finance.payouts", "orders.read", "sellers.read", "audit.read"],
  MODERATOR: ["sellers.read", "sellers.approve", "categories.manage", "orders.read", "disputes.read", "disputes.resolve", "users.read"],
  SUPPORT: ["users.read", "orders.read", "disputes.read", "disputes.resolve", "sellers.read"],
};

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "") || "store";
}

async function main() {
  // 1. Upsert permissions
  const permByKey = new Map<string, string>();
  for (const perm of ADMIN_PERMISSIONS) {
    const record = await prisma.adminPermission.upsert({
      where: { key: perm.key },
      update: { description: perm.description, module: perm.module },
      create: perm,
    });
    permByKey.set(perm.key, record.id);
  }

  // 2. Upsert roles & role-permissions
  const roleByName = new Map<string, string>();
  for (const [roleName, keys] of Object.entries(ROLE_PERMISSION_MAP)) {
    const role = await prisma.adminRole.upsert({
      where: { name: roleName },
      update: {},
      create: {
        name: roleName,
        description: `${roleName} administrator role`,
        isSystem: true,
      },
    });
    roleByName.set(roleName, role.id);

    for (const key of keys) {
      const permissionId = permByKey.get(key);
      if (!permissionId) continue;
      await prisma.adminRolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }

  // 3. Backfill Customer -> CustomerProfile
  const customers = await prisma.customer.findMany({ include: { user: true } });
  let customerProfilesCreated = 0;
  for (const customer of customers) {
    if (!customer.user) continue;
    await prisma.customerProfile.upsert({
      where: { userId: customer.user.id },
      update: {},
      create: {
        userId: customer.user.id,
        displayName: customer.name,
        phone: customer.contactNumber,
        isPhoneVerified: customer.isPhoneVerified,
        defaultAddress: customer.address,
      },
    });
    customerProfilesCreated++;
  }

  // 4. Backfill Seller -> SellerProfile + Store + SellerMembership
  const sellers = await prisma.seller.findMany({ include: { user: true } });
  let storesBackfilled = 0;
  for (const seller of sellers) {
    if (!seller.user) continue;

    await prisma.sellerProfile.upsert({
      where: { userId: seller.user.id },
      update: {},
      create: {
        userId: seller.user.id,
        legalName: seller.name,
        businessEmail: seller.email,
        phone: seller.contactNumber,
        isPhoneVerified: seller.isPhoneVerified,
      },
    });

    const baseSlug = slugify(seller.storeName);
    let store = await prisma.store.findUnique({ where: { legacySellerId: seller.id } });
    if (!store) {
      const existingSlug = await prisma.store.findUnique({ where: { slug: baseSlug } });
      const slug = existingSlug ? `${baseSlug}-${seller.id.slice(0, 6)}` : baseSlug;
      store = await prisma.store.create({
        data: {
          name: seller.storeName,
          slug,
          description: seller.storeDescription,
          status: seller.isApproved ? StoreStatus.APPROVED : StoreStatus.PENDING,
          commissionRate: seller.commissionRate,
          legacySellerId: seller.id,
          legacySellerEmail: seller.email,
          isDeleted: seller.isDeleted,
        },
      });
    }

    await prisma.sellerMembership.upsert({
      where: { userId_storeId: { userId: seller.user.id, storeId: store.id } },
      update: {},
      create: {
        userId: seller.user.id,
        storeId: store.id,
        role: SellerMembershipRole.OWNER,
        status: SellerMembershipStatus.ACTIVE,
        permissions: ["*"],
      },
    });
    storesBackfilled++;
  }

  // 5. Backfill Admin -> AdminAccount
  const admins = await prisma.admin.findMany({ include: { user: true } });
  let adminAccountsBackfilled = 0;
  for (const admin of admins) {
    const roleId = roleByName.get(admin.adminRole) || roleByName.get("SUPPORT")!;
    await prisma.adminAccount.upsert({
      where: { email: admin.email },
      update: {},
      create: {
        email: admin.email,
        name: admin.name,
        passwordHash: admin.user?.password || null,
        status: admin.isDeleted ? AdminAccountStatus.SUSPENDED : AdminAccountStatus.ACTIVE,
        roleId,
        mfaEnabled: true,
      },
    });
    adminAccountsBackfilled++;
  }

  console.log(
    JSON.stringify(
      {
        permissions: ADMIN_PERMISSIONS.length,
        roles: Object.keys(ROLE_PERMISSION_MAP).length,
        customerProfilesBackfilled: customerProfilesCreated,
        storesBackfilled,
        adminAccountsBackfilled,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error("Backfill failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
