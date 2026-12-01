import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const backupDir = path.join(__dirname, "..", "backups");
  fs.mkdirSync(backupDir, { recursive: true });

  const [
    users,
    customers,
    sellers,
    admins,
    addresses,
    categories,
    brands,
    products,
    orders,
    orderItems,
    payouts,
    withdrawalRequests,
    coupons,
    disputes,
    adminActivityLogs,
  ] = await Promise.all([
    prisma.user.findMany(),
    prisma.customer.findMany(),
    prisma.seller.findMany(),
    prisma.admin.findMany(),
    prisma.address.findMany(),
    prisma.category.findMany(),
    prisma.brand.findMany(),
    prisma.product.findMany(),
    prisma.order.findMany(),
    prisma.orderItem.findMany(),
    prisma.payout.findMany(),
    prisma.withdrawalRequest.findMany(),
    prisma.coupon.findMany(),
    prisma.dispute.findMany(),
    prisma.adminActivityLog.findMany(),
  ]);

  const counts = {
    users: users.length,
    customers: customers.length,
    sellers: sellers.length,
    admins: admins.length,
    addresses: addresses.length,
    categories: categories.length,
    brands: brands.length,
    products: products.length,
    orders: orders.length,
    orderItems: orderItems.length,
    payouts: payouts.length,
    withdrawalRequests: withdrawalRequests.length,
    coupons: coupons.length,
    disputes: disputes.length,
    adminActivityLogs: adminActivityLogs.length,
  };

  const backupPath = path.join(backupDir, "pre-portal-migration-backup.json");
  fs.writeFileSync(
    backupPath,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        counts,
        data: {
          users,
          customers,
          sellers,
          admins,
          addresses,
          categories,
          brands,
          products,
          orders,
          orderItems,
          payouts,
          withdrawalRequests,
          coupons,
          disputes,
          adminActivityLogs,
        },
      },
      null,
      2
    )
  );

  console.log("Backup created:", backupPath);
  console.log("Row counts:", JSON.stringify(counts, null, 2));
}

main()
  .catch((err) => {
    console.error("Backup failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
