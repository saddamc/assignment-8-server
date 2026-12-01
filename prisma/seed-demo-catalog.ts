import { PrismaClient, ProductStatus, ProductApprovalStatus, UserRole, UserStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { demoProductsCatalog } from './demo-catalog-data';

const prisma = new PrismaClient();

async function seedDemoCatalog() {
  console.log('--- CABRO DEMO PRODUCT CATALOG SEEDER ---');

  // 1. SAFETY & PRODUCTION CHECK
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('FATAL: Demo catalog seeding is BLOCKED in production environment.');
    console.error('To override for authorized staging/demo deployments, set ALLOW_DEMO_SEED=true.');
    process.exit(1);
  }

  console.log(`Verified environment safe for seeding: NODE_ENV=${process.env.NODE_ENV || 'development'}`);

  // 2. DEDICATED DEMO SELLER SETUP
  const demoSellerEmail = 'demo-seller@cabro.com';
  console.log(`Configuring dedicated demo seller: ${demoSellerEmail}...`);

  const hashedPassword = await bcrypt.hash('DemoSellerPass123!', 10);

  const demoUser = await prisma.user.upsert({
    where: { email: demoSellerEmail },
    update: {
      role: UserRole.SELLER,
      status: UserStatus.ACTIVE
    },
    create: {
      email: demoSellerEmail,
      password: hashedPassword,
      name: 'Cabro Demo Store',
      role: UserRole.SELLER,
      status: UserStatus.ACTIVE
    }
  });

  const demoSeller = await prisma.seller.upsert({
    where: { email: demoSellerEmail },
    update: {
      name: 'Cabro Demo Store',
      storeName: 'Cabro Official Demo Store',
      isApproved: true,
      autoApproveProducts: true,
      trustScore: 98.5
    },
    create: {
      email: demoSellerEmail,
      name: 'Cabro Demo Store',
      storeName: 'Cabro Official Demo Store',
      contactNumber: '+8801700000000',
      address: 'Cabro Marketplace HQ, Gulshan-2, Dhaka, Bangladesh',
      isApproved: true,
      autoApproveProducts: true,
      trustScore: 98.5
    }
  });

  console.log(`Demo seller active: ${demoSeller.storeName} (${demoSeller.email})`);

  // 3. BRANDS SETUP
  const brandList = [
    { name: 'Apple', slug: 'apple', desc: 'Premium consumer electronics, computing, and smart accessories.' },
    { name: 'Samsung', slug: 'samsung', desc: 'Global technology innovator in displays, mobile, and appliances.' },
    { name: 'Sony', slug: 'sony', desc: 'World leader in audio, cameras, imaging, and gaming consoles.' },
    { name: 'Philips', slug: 'philips', desc: 'Innovative health, personal grooming, and home electronics.' },
    { name: 'Nike', slug: 'nike', desc: 'Iconic athletic apparel, footwear, and sports gear.' },
    { name: 'Adidas', slug: 'adidas', desc: 'High-performance sportswear, sneakers, and running technology.' },
    { name: 'Casio', slug: 'casio', desc: 'Precision digital and analog timepieces and scientific calculators.' },
    { name: 'Ray-Ban', slug: 'ray-ban', desc: 'Timeless sunglasses and luxury eyewear crafted since 1937.' },
    { name: 'Maybelline', slug: 'maybelline', desc: 'Trend-setting cosmetics, makeup, and beauty products.' },
    { name: 'Tefal', slug: 'tefal', desc: 'Pioneering non-stick cookware and modern kitchen appliances.' },
    { name: 'Baseus', slug: 'baseus', desc: 'Functional, aesthetic automotive accessories and smart consumer tech.' },
    { name: 'LEGO', slug: 'lego', desc: 'World-renowned creative construction toys and Technic engineering kits.' },
    { name: 'Wilson', slug: 'wilson', desc: 'Championship-grade tennis rackets, basketballs, and sports equipment.' },
    { name: 'Tissot', slug: 'tissot', desc: 'Heritage Swiss watchmaking excellence since 1853.' },
    { name: 'Cabro Basics', slug: 'cabro-basics', desc: 'Curated everyday essentials for home, fashion, and lifestyle.' }
  ];

  console.log('Seeding brands...');
  const brandMap = new Map<string, string>();
  for (const b of brandList) {
    const brand = await prisma.brand.upsert({
      where: { slug: b.slug },
      update: { name: b.name, description: b.desc },
      create: { name: b.name, slug: b.slug, description: b.desc }
    });
    brandMap.set(b.name, brand.id);
  }
  console.log(`Upserted ${brandMap.size} brands.`);

  // 4. FETCH CATEGORIES FOR HIERARCHY RESOLUTION
  console.log('Fetching category database for slug-to-ID mapping...');
  const categories = await prisma.category.findMany();
  const categoryMap = new Map<string, string>();
  categories.forEach(c => categoryMap.set(c.slug, c.id));

  // 5. SEED ALL 108 DEMO PRODUCTS
  console.log(`Starting upsert of ${demoProductsCatalog.length} demo products across 54 leaf categories...`);

  let createdCount = 0;
  let updatedCount = 0;
  const seededProductIds: string[] = [];

  for (const p of demoProductsCatalog) {
    const categoryId = categoryMap.get(p.rootCategorySlug);
    const subCategoryId = categoryMap.get(p.subCategorySlug);

    if (!categoryId) {
      console.warn(`Warning: Root category slug "${p.rootCategorySlug}" not found in DB!`);
    }
    if (!subCategoryId) {
      console.warn(`Warning: Leaf subcategory slug "${p.subCategorySlug}" not found in DB!`);
    }

    const brandId = brandMap.get(p.brandName) || brandMap.get('Cabro Basics');

    const productPayload = {
      name: p.name,
      slug: p.slug,
      sku: p.sku,
      description: p.description,
      shortDescription: p.shortDescription,
      price: p.price,
      discount: p.discount,
      discountPrice: p.discountPrice,
      stock: p.stock,
      shippingCost: p.shippingCost,
      images: p.images,
      categoryId: categoryId || null,
      subCategoryId: subCategoryId || null,
      childCategoryId: null,
      brandId: brandId || null,
      sellerEmail: demoSellerEmail,
      status: ProductStatus.PUBLISHED,
      isPublished: true,
      isDemo: true,
      seoTitle: p.seoTitle,
      seoDescription: p.seoDescription,
      seoKeywords: p.seoKeywords
    };

    const existingProduct = await prisma.product.findUnique({
      where: { sku: p.sku }
    });

    let productRecord;
    if (existingProduct) {
      productRecord = await prisma.product.update({
        where: { sku: p.sku },
        data: productPayload
      });
      updatedCount++;
    } else {
      productRecord = await prisma.product.create({
        data: productPayload
      });
      createdCount++;
    }

    seededProductIds.push(productRecord.id);

    // Upsert ProductApproval as APPROVED
    await prisma.productApproval.upsert({
      where: { productId: productRecord.id },
      update: {
        status: ProductApprovalStatus.APPROVED,
        reviewedBy: 'system-demo-seed',
        reviewNote: 'Pre-approved demo catalog product',
        reviewedAt: new Date()
      },
      create: {
        productId: productRecord.id,
        status: ProductApprovalStatus.APPROVED,
        reviewedBy: 'system-demo-seed',
        reviewNote: 'Pre-approved demo catalog product',
        submittedAt: new Date(),
        reviewedAt: new Date()
      }
    });

    // Handle Variants if any
    if (p.variants && p.variants.length > 0) {
      for (const variantGroup of p.variants) {
        for (const opt of variantGroup.options) {
          const variantSku = `${p.sku}-${opt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase()}`;
          const isSize = variantGroup.name.toLowerCase().includes('size') || variantGroup.name.toLowerCase().includes('waist') || variantGroup.name.toLowerCase().includes('length') || variantGroup.name.toLowerCase().includes('age');
          const isColor = variantGroup.name.toLowerCase().includes('color');

          await prisma.productVariant.upsert({
            where: { sku: variantSku },
            update: {
              stock: Math.floor(p.stock / variantGroup.options.length),
              price: p.price
            },
            create: {
              productId: productRecord.id,
              sku: variantSku,
              price: p.price,
              stock: Math.floor(p.stock / variantGroup.options.length),
              size: isSize ? opt : null,
              color: isColor ? opt : null
            }
          });
        }
      }
    }
  }

  console.log(`Product seeding complete! Created: ${createdCount}, Updated: ${updatedCount}, Total: ${seededProductIds.length}`);

  // 6. FLASH SALES SEEDING (10 Diverse Demo Products)
  console.log('Seeding 10 active Flash Sale campaign records...');
  // Clean up any stale demo flash sales
  await prisma.flashSale.deleteMany({
    where: { sellerEmail: demoSellerEmail }
  });

  // Select 10 products across different categories
  const flashSaleSkus = [
    'DEMO-ELEC-MOB-001', // iPhone 15 Pro Max
    'DEMO-ELEC-AUD-001', // Sony Headphones
    'DEMO-FASH-SHO-001', // Nike Air Force 1
    'DEMO-HOME-KTN-001', // Tefal Cookware
    'DEMO-BEAU-SKN-001', // COSRX Snail Mucin
    'DEMO-WAT-MEN-001',  // Tissot PRX Watch
    'DEMO-SPRT-FIT-001', // Bowflex Dumbbells
    'DEMO-BOOK-TXT-001', // Atomic Habits
    'DEMO-AUTO-VAC-001', // Baseus Car Vacuum
    'DEMO-BABY-TOY-001'  // LEGO Bugatti
  ];

  const now = new Date();
  const startTime = new Date(now.getTime() - 24 * 60 * 60 * 1000); // Started 1 day ago
  const endTime = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // Ends in 7 days

  let flashSaleCount = 0;
  for (const sku of flashSaleSkus) {
    const prod = await prisma.product.findUnique({ where: { sku } });
    if (prod) {
      // 25% additional flash discount off regular price
      const flashPrice = Number((prod.price * 0.75).toFixed(2));
      await prisma.flashSale.create({
        data: {
          sellerEmail: demoSellerEmail,
          productId: prod.id,
          salePrice: flashPrice,
          quantity: 25,
          soldCount: 0, // Real counter, zero fake sales
          startTime,
          endTime,
          isActive: true
        }
      });
      flashSaleCount++;
    }
  }

  console.log(`Flash Sales seeded: ${flashSaleCount} active campaign products.`);
  console.log('--- SEEDING COMPLETED SUCCESSFULLY ---');
}

seedDemoCatalog()
  .catch((e) => {
    console.error('Seeding failed with error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
