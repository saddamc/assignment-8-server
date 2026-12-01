/**
 * Seed script to bootstrap the marketplace: initial super-admin account,
 * admin console roles/permissions, and the portal AdminAccount backing it.
 * Run once: npx ts-node --transpile-only prisma/seed.ts
 */

import {
    PrismaClient,
    UserRole,
    AdminAccountStatus,
} from '@prisma/client';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '../.env') });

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

/**
 * Cabro's storefront taxonomy. Keeping the hierarchy in the seed makes a new
 * development or staging database immediately usable, while `upsert` keeps
 * repeated seed runs safe.
 */
const CATEGORY_TREE = [
    {
        name: "Electronics & Technology",
        slug: "electronics-technology",
        description: "Mobiles, computing, entertainment and home technology.",
        children: ["Mobiles & Tablets", "Computers", "TV & Audio", "Cameras", "Gaming", "Home Appliances"],
    },
    {
        name: "Fashion",
        slug: "fashion",
        description: "Clothing, footwear, bags and accessories for every style.",
        children: ["Men's Fashion", "Women's Fashion", "Kids' Fashion", "Shoes", "Bags", "Clothing Accessories"],
    },
    {
        name: "Home & Kitchen",
        slug: "home-kitchen",
        description: "Everything for comfortable, organised everyday living.",
        children: ["Furniture", "Kitchen & Dining", "Home Decor", "Bedding & Bath", "Lighting", "Storage"],
    },
    {
        name: "Beauty & Personal Care",
        slug: "beauty-personal-care",
        description: "Beauty, grooming and personal-care essentials.",
        children: ["Skincare", "Makeup", "Hair Care", "Fragrances", "Bath & Body", "Men's Grooming"],
    },
    {
        name: "Mother, Baby & Toys",
        slug: "mother-baby-toys",
        description: "Thoughtful essentials for parents, babies and children.",
        children: ["Baby Clothing", "Diapers & Care", "Feeding", "Baby Gear", "Toys", "Educational Toys"],
    },
    {
        name: "Watches & Jewellery",
        slug: "watches-jewellery",
        description: "Watches, jewellery and finishing accessories.",
        children: ["Men's Watches", "Women's Watches", "Jewellery", "Fashion Jewellery", "Sunglasses"],
    },
    {
        name: "Grocery & Pets",
        slug: "grocery-pets",
        description: "Daily essentials for the household and pets.",
        children: ["Food & Grocery", "Snacks", "Beverages", "Cooking Essentials", "Cleaning", "Pet Supplies"],
    },
    {
        name: "Sports & Outdoors",
        slug: "sports-outdoors",
        description: "Fitness, sports and outdoor adventure gear.",
        children: ["Fitness Equipment", "Sportswear", "Sports Equipment", "Camping", "Cycling"],
    },
    {
        name: "Books & Stationery",
        slug: "books-stationery",
        description: "Books and supplies for school, work and creativity.",
        children: ["Books", "School Supplies", "Office Supplies", "Art & Craft"],
    },
    {
        name: "Automotive & Motorbike",
        slug: "automotive-motorbike",
        description: "Accessories, parts and care for cars and motorcycles.",
        children: ["Car Accessories", "Motorcycle Accessories", "Parts & Tools", "Car Care"],
    },
] as const;

const toSlug = (value: string) =>
    value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

async function main() {
    const email = 'admin@gmail.com';
    const password = '123456';
    const name = 'Super Admin';
    const contactNumber = '+1234567890';
    const hashedPassword = await bcrypt.hash(password, 10);

    // 1. Legacy User + Admin rows (used by legacy marketplace endpoints)
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (!existingUser) {
        await prisma.$transaction(async (tx) => {
            await tx.user.create({
                data: {
                    email,
                    name,
                    password: hashedPassword,
                    role: UserRole.ADMIN,
                },
            });
            await tx.admin.create({
                data: { name, email, contactNumber },
            });
        });
        console.log(`✓ Admin user created: ${email}`);
    } else {
        console.log(`✓ Admin user already exists: ${email}`);
    }

    // 2. Admin Console roles + permissions (idempotent)
    const permByKey = new Map<string, string>();
    for (const perm of ADMIN_PERMISSIONS) {
        const record = await prisma.adminPermission.upsert({
            where: { key: perm.key },
            update: { description: perm.description, module: perm.module },
            create: perm,
        });
        permByKey.set(perm.key, record.id);
    }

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

    // 3. Portal AdminAccount backing the Admin Console login (mandatory MFA)
    const superAdminRoleId = roleByName.get("SUPER_ADMIN")!;
    const adminAccount = await prisma.adminAccount.upsert({
        where: { email },
        update: {
            name,
            passwordHash: existingUser?.password || hashedPassword,
            status: AdminAccountStatus.ACTIVE,
        },
        create: {
            email,
            name,
            passwordHash: hashedPassword,
            status: AdminAccountStatus.ACTIVE,
            roleId: superAdminRoleId,
            mfaEnabled: true,
        },
    });

    // 4. Storefront category hierarchy (10 main categories, 54 subcategories)
    let seededCategoryCount = 0;
    for (const category of CATEGORY_TREE) {
        const parent = await prisma.category.upsert({
            where: { slug: category.slug },
            update: {
                name: category.name,
                description: category.description,
                parentId: null,
            },
            create: {
                name: category.name,
                slug: category.slug,
                description: category.description,
            },
        });

        for (const childName of category.children) {
            const slug = `${category.slug}-${toSlug(childName)}`;
            await prisma.category.upsert({
                where: { slug },
                update: { name: childName, parentId: parent.id },
                create: { name: childName, slug, parentId: parent.id },
            });
            seededCategoryCount++;
        }
    }

    console.log('✅ Seed complete');
    console.log(`   Admin Console: ${adminAccount.email} @ ${adminAccount.roleId ? '' : ''}(role ${'SUPER_ADMIN'})`);
    console.log(`   Email:    ${email}`);
    console.log(`   Password: ${password}`);
    console.log(`   Categories: ${CATEGORY_TREE.length} main / ${seededCategoryCount} subcategories`);
    console.log('   ⚠️  Change the password after first login!');
}

main()
    .catch((e) => {
        console.error('❌ Seed failed:', e.message);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());
