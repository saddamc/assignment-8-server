import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function run() {
  const categories = await prisma.category.findMany({
    include: { children: true, parent: true },
    orderBy: { name: 'asc' }
  });
  const products = await prisma.product.findMany({
    select: {
      id: true,
      name: true,
      sku: true,
      categoryId: true,
      subCategoryId: true,
      childCategoryId: true,
      images: true,
      status: true,
      isPublished: true,
      sellerEmail: true,
      price: true
    }
  });
  console.log('Total categories in DB:', categories.length);
  const parents = categories.filter((c) => !c.parentId);
  console.log('Main categories (parentId null):', parents.length);
  const leaves = categories.filter((c) => c.children.length === 0);
  console.log('Leaf categories (no children):', leaves.length);

  console.log('\n--- Main Categories and their children ---');
  for (const parent of parents) {
    console.log(`* [${parent.name}] (slug: ${parent.slug}, id: ${parent.id}) -> ${parent.children.length} subcategories:`);
    for (const child of parent.children) {
      console.log(`    - ${child.name} (slug: ${child.slug}, id: ${child.id})`);
    }
  }

  console.log('\nTotal products in DB:', products.length);
  products.forEach((p) => {
    console.log(` - Product: ${p.name} | SKU: ${p.sku} | Images: ${p.images?.length} | Published: ${p.isPublished} | Status: ${p.status}`);
  });

  const sellers = await prisma.seller.findMany({
    select: { email: true, name: true, storeName: true, isApproved: true }
  });
  console.log('\nSellers in DB:', sellers.length, JSON.stringify(sellers, null, 2));

  const flashSales = await prisma.flashSale.findMany({
    include: { product: { select: { name: true } } }
  });
  console.log('\nFlashSales in DB:', flashSales.length, JSON.stringify(flashSales, null, 2));

  const brands = await prisma.brand.findMany();
  console.log('\nBrands in DB:', brands.length);

  await prisma.$disconnect();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
