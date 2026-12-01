export const productSearchableFields = ["name", "description", "shortDescription", "sku"];

export const productFilterableFields = [
    "searchTerm",
    "categoryId",
    "categoryIds",
    "subCategoryId",
    "childCategoryId",
    "categorySlug",
    "brandId",
    "brandIds",
    "brandSlug",
    "sellerEmail",
    "minPrice",
    "maxPrice",
    "priceRanges",
    "minRating",
    "inStock",
    "sale",
    "status",
    "featured",
];

// Whitelist of columns the public listing may order by. Prevents arbitrary
// client-supplied sortBy values from causing Prisma 500s.
export const productSortableFields = [
    "createdAt",
    "price",
    "name",
    "discount",
    "viewCount",
];

export const sellerProductFilterableFields = [
    "searchTerm",
    "status",
    "categoryId",
    "inStock",
];

export const categoryFilterableFields = ["searchTerm", "parentId"];
export const brandFilterableFields = ["searchTerm"];
