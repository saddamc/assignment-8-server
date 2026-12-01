import { Prisma, ProductStatus } from "@prisma/client";
import { prisma } from "../../shared/prisma";
import { IOptions, paginationHelper } from "../../helper/paginationHelper";
import { productSearchableFields, sellerProductFilterableFields, productSortableFields } from "./product.constant";
import { fileUploader } from "../../helper/fileUploader";
import { Request } from "express";
import ApiError from "../../errors/ApiError";
import httpStatus from "http-status";
import { IJWTPayload } from "../../types/common";

interface ProductVariantMutationPayload {
    sku?: string;
    size?: string;
    color?: string;
    stock?: number;
    price?: number;
}

// ===================== CATEGORY =====================

const generateSlug = (name: string) =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

const createCategory = async (payload: { name: string; slug?: string; image?: string; description?: string; parentId?: string | null }) => {
    const slug = payload.slug || generateSlug(payload.name);
    const result = await prisma.category.create({
        data: { ...payload, slug }
    });
    return result;
};

// Hierarchical tree: top-level categories with nested children/grandchildren
const getCategoryTree = async () => {
    const allCategories = await prisma.category.findMany({
        orderBy: { name: "asc" },
        include: {
            _count: { select: { products: true } }
        }
    });

    type CatNode = typeof allCategories[0] & { children: CatNode[] };
    const map = new Map<string, CatNode>();
    allCategories.forEach(c => map.set(c.id, { ...c, children: [] }));

    const roots: CatNode[] = [];
    map.forEach(c => {
        if (c.parentId) {
            map.get(c.parentId)?.children.push(c);
        } else {
            roots.push(c);
        }
    });
    return roots;
};

const getSubcategories = async (parentId: string) => {
    return prisma.category.findMany({
        where: { parentId },
        orderBy: { name: "asc" },
        include: { _count: { select: { products: true } } }
    });
};

const getAllCategories = async (params: any, options: IOptions) => {
    const { page, limit, skip, sortBy, sortOrder } = paginationHelper.calculatePagination(options);
    const { searchTerm, parentId } = params;

    const where: Prisma.CategoryWhereInput = {
        ...(searchTerm ? { OR: [{ name: { contains: searchTerm, mode: "insensitive" } }, { description: { contains: searchTerm, mode: "insensitive" } }] } : {}),
        ...(parentId !== undefined ? { parentId: parentId === "null" ? null : parentId } : {}),
    };

    const [data, total] = await Promise.all([
        prisma.category.findMany({
            where,
            skip,
            take: limit,
            orderBy: { [sortBy || "createdAt"]: sortOrder || "desc" },
            include: { _count: { select: { products: true } } }
        }),
        prisma.category.count({ where })
    ]);

    return { meta: { page, limit, total }, data };
};

const getCategoryById = async (id: string) => {
    return prisma.category.findUniqueOrThrow({
        where: { id },
        include: { _count: { select: { products: true } } }
    });
};

const updateCategory = async (id: string, payload: { name?: string; slug?: string; image?: string; description?: string; parentId?: string | null }) => {
    const data: any = { ...payload };
    if (payload.name && !payload.slug) {
        data.slug = generateSlug(payload.name);
    }

    if (payload.parentId !== undefined) {
        if (payload.parentId === id) {
            throw new ApiError(httpStatus.BAD_REQUEST, "A category cannot be its own parent.");
        }

        if (payload.parentId) {
            let currentParentId = payload.parentId;
            while (currentParentId) {
                const parentCat = await prisma.category.findUnique({ where: { id: currentParentId } });
                if (!parentCat) break;
                if (parentCat.parentId === id) {
                    throw new ApiError(httpStatus.BAD_REQUEST, "Circular reference detected in category hierarchy.");
                }
                currentParentId = parentCat.parentId || '';
            }
        }
    }

    const result = await prisma.category.update({ where: { id }, data });

    // Sync products under this category to enforce parent-child category consistency in the DB
    if (payload.parentId !== undefined) {
        if (payload.parentId === null) {
            // Became root category
            await prisma.product.updateMany({
                where: { subCategoryId: id },
                data: { categoryId: id, subCategoryId: null, childCategoryId: null }
            });
        } else {
            // Moved to new parent
            await prisma.product.updateMany({
                where: { subCategoryId: id },
                data: { categoryId: payload.parentId }
            });
        }
    }

    return result;
};

const deleteCategory = async (id: string) => {
    return prisma.category.delete({ where: { id } });
};

// ===================== BRAND =====================

const createBrand = async (payload: { name: string; slug?: string; logo?: string; description?: string }) => {
    const slug = payload.slug || generateSlug(payload.name);
    return prisma.brand.create({ data: { ...payload, slug } });
};

const getAllBrands = async (params: any, options: IOptions) => {
    const { page, limit, skip, sortBy, sortOrder } = paginationHelper.calculatePagination(options);
    const { searchTerm } = params;

    const where: Prisma.BrandWhereInput = searchTerm
        ? { OR: [{ name: { contains: searchTerm, mode: "insensitive" } }, { description: { contains: searchTerm, mode: "insensitive" } }] }
        : {};

    const [data, total] = await Promise.all([
        prisma.brand.findMany({
            where,
            skip,
            take: limit,
            orderBy: { [sortBy || "name"]: sortOrder || "asc" },
            include: { _count: { select: { products: true } } }
        }),
        prisma.brand.count({ where })
    ]);

    return { meta: { page, limit, total }, data };
};

const getBrandById = async (id: string) => {
    return prisma.brand.findUniqueOrThrow({
        where: { id },
        include: { _count: { select: { products: true } } }
    });
};

const updateBrand = async (id: string, payload: { name?: string; slug?: string; logo?: string; description?: string }) => {
    const data: any = { ...payload };
    if (payload.name && !payload.slug) {
        data.slug = generateSlug(payload.name);
    }
    return prisma.brand.update({ where: { id }, data });
};

const deleteBrand = async (id: string) => {
    return prisma.brand.delete({ where: { id } });
};

// ===================== PRODUCT =====================

const createProduct = async (user: IJWTPayload, req: Request) => {
    // Verify seller profile exists in sellers table (not just users table)
    const sellerProfile = await prisma.seller.findUnique({ where: { email: user.email } });
    if (!sellerProfile) {
        throw new ApiError(
            httpStatus.FORBIDDEN,
            'Seller profile not found. Please complete your seller registration before adding products.'
        );
    }

    const files = req.files as Express.Multer.File[];
    const images: string[] = [];

    if (files && files.length > 0) {
        for (const file of files) {
            const uploadResult = await fileUploader.uploadToCloudinary(file);
            if (uploadResult?.secure_url) {
                images.push(uploadResult.secure_url);
            }
        }
    }

    // Resolve dynamic category hierarchy
    let resolvedCategoryId: string | undefined = req.body.categoryId || undefined;
    let resolvedSubCategoryId: string | undefined = req.body.subCategoryId || undefined;
    let resolvedChildCategoryId: string | undefined = req.body.childCategoryId || undefined;

    if (resolvedChildCategoryId) {
        const childCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedChildCategoryId } });
        resolvedSubCategoryId = childCat.parentId || undefined;
        if (resolvedSubCategoryId) {
            const subCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedSubCategoryId } });
            resolvedCategoryId = subCat.parentId || undefined;
        }
    } else if (resolvedSubCategoryId) {
        const subCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedSubCategoryId } });
        resolvedCategoryId = subCat.parentId || undefined;
    } else if (resolvedCategoryId) {
        await prisma.category.findUniqueOrThrow({ where: { id: resolvedCategoryId } });
    }

    // Auto-generate slug from name or provided slug
    const baseSlug = generateSlug(req.body.slug || req.body.name);
    let slug = baseSlug;
    let slugSuffix = 1;
    while (await prisma.product.findUnique({ where: { slug } })) {
        slug = `${baseSlug}-${slugSuffix++}`;
    }

    // Auto-generate SKU if not provided
    const sku = req.body.sku || `SKU-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const regularPrice = Number(req.body.price);
    if (!Number.isFinite(regularPrice) || regularPrice <= 0) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Regular price must be a positive number");
    }

    const hasDiscountPrice = req.body.discountPrice !== undefined && req.body.discountPrice !== null && req.body.discountPrice !== "";
    const discountPrice = hasDiscountPrice ? Number(req.body.discountPrice) : undefined;
    if (hasDiscountPrice) {
        if (!Number.isFinite(discountPrice!) || discountPrice! <= 0) {
            throw new ApiError(httpStatus.BAD_REQUEST, "Discount price must be a positive number");
        }
        if (discountPrice! >= regularPrice) {
            throw new ApiError(httpStatus.BAD_REQUEST, "Discount price must be lower than regular price");
        }
    }

    const fallbackDiscount = Number(req.body.discount) || 0;
    const computedDiscount = hasDiscountPrice
        ? Math.round(((regularPrice - discountPrice!) / regularPrice) * 100)
        : fallbackDiscount;

    const productData = {
        name: req.body.name,
        slug,
        shortDescription: req.body.shortDescription || undefined,
        description: req.body.description,
        price: regularPrice,
        discountPrice,
        discount: computedDiscount,
        sku,
        stock: Number(req.body.stock) || 0,
        status: (req.body.status as ProductStatus) || ProductStatus.DRAFT,
        categoryId: resolvedCategoryId,
        subCategoryId: resolvedSubCategoryId,
        childCategoryId: resolvedChildCategoryId,
        brandId: req.body.brandId || undefined,
        sellerEmail: user.email,
        seoTitle: req.body.seoTitle || undefined,
        seoDescription: req.body.seoDescription || undefined,
        seoKeywords: req.body.seoKeywords ? JSON.parse(req.body.seoKeywords) : [],
        shippingCost: req.body.shippingCost !== undefined && req.body.shippingCost !== '' ? Number(req.body.shippingCost) : undefined,
        images
    };

    const result = await prisma.$transaction(async (tnx) => {
        const product = await tnx.product.create({
            data: productData,
            include: {
                category: true,
                subCategory: true,
                childCategory: true,
                brand: true,
                seller: { select: { id: true, name: true, storeName: true, email: true, autoApproveProducts: true, trustScore: true } }
            }
        });

        // If submitted as PENDING, create an approval record
        if (productData.status === ProductStatus.PENDING) {
            // Trusted seller: auto-approve immediately
            if (sellerProfile.autoApproveProducts && sellerProfile.isApproved) {
                await tnx.product.update({
                    where: { id: product.id },
                    data: { status: ProductStatus.PUBLISHED, isPublished: true }
                });
                await tnx.productApproval.create({
                    data: {
                        productId:  product.id,
                        status:     'APPROVED',
                        reviewedBy: 'system:auto-approve',
                        reviewNote: 'Auto-approved: trusted seller',
                        reviewedAt: new Date(),
                        submittedAt: new Date(),
                    }
                });
                await tnx.productApprovalHistory.create({
                    data: {
                        productId:  product.id,
                        status:     'APPROVED',
                        reviewedBy: 'system:auto-approve',
                        reviewNote: 'Auto-approved: trusted seller',
                    }
                });
            } else {
                // Normal seller: queue for manual review
                await tnx.productApproval.create({
                    data: { productId: product.id, status: 'PENDING', submittedAt: new Date() }
                });
            }
        }

        return product;
    });

    return result;
};

const getAllProducts = async (params: any, options: IOptions, adminView = false) => {
    const { page, limit, skip, sortBy, sortOrder } = paginationHelper.calculatePagination(options);
    const { searchTerm, categoryId, categoryIds, categorySlug, brandId, brandIds, brandSlug, sellerEmail, minPrice, maxPrice, priceRanges, minRating, inStock, sale, featured, ...filterData } = params;
    // Guard against arbitrary client-supplied sortBy values causing Prisma 500s.
    const safeSortBy = productSortableFields.includes(sortBy) ? sortBy : "createdAt";

    const categoryIdsArray = Array.isArray(categoryIds)
        ? categoryIds.flatMap((value) => String(value).split(",").filter(Boolean))
        : typeof categoryIds === "string"
            ? categoryIds.split(",").filter(Boolean)
            : [];

    const brandIdsArray = Array.isArray(brandIds)
        ? brandIds.flatMap((value) => String(value).split(",").filter(Boolean))
        : typeof brandIds === "string"
            ? brandIds.split(",").filter(Boolean)
            : [];

    const rangeConditions: Prisma.ProductWhereInput[] = [];
    const priceRangesArray = Array.isArray(priceRanges)
        ? priceRanges.flatMap((value) => String(value).split(",").filter(Boolean))
        : typeof priceRanges === "string"
            ? priceRanges.split(",").filter(Boolean)
            : [];

    if (priceRangesArray.length > 0) {
        for (const range of priceRangesArray) {
            const [min, max] = range.split("-");
            const priceCondition: any = {};
            if (min) priceCondition.gte = Number(min);
            if (max) priceCondition.lte = Number(max);
            if (Object.keys(priceCondition).length > 0) {
                rangeConditions.push({ price: priceCondition });
            }
        }
    }

    const andConditions: Prisma.ProductWhereInput[] = [];

    // Always exclude deleted products
    andConditions.push({ isDeleted: false });

    // Public listing: only show published products
    if (!adminView) {
        andConditions.push({ isPublished: true });
    }

    if (searchTerm) {
        andConditions.push({
            OR: productSearchableFields.map(field => ({
                [field]: { contains: searchTerm, mode: "insensitive" }
            }))
        });
    }

    // Products keep the complete taxonomy in categoryId, subCategoryId and
    // childCategoryId. A storefront category filter must therefore match any
    // level, otherwise selecting a subcategory would incorrectly return zero
    // products because its id is stored in subCategoryId rather than categoryId.
    const selectedCategoryIds = new Set(categoryIdsArray);
    if (categoryId) selectedCategoryIds.add(String(categoryId));
    if (categorySlug) {
        const category = await prisma.category.findUnique({
            where: { slug: String(categorySlug) },
            select: { id: true },
        });
        if (category) selectedCategoryIds.add(category.id);
    }

    if (selectedCategoryIds.size > 0) {
        const ids = [...selectedCategoryIds];
        andConditions.push({
            OR: [
                { categoryId: { in: ids } },
                { subCategoryId: { in: ids } },
                { childCategoryId: { in: ids } },
            ],
        });
    }

    if (brandIdsArray.length > 0) {
        andConditions.push({ brandId: { in: brandIdsArray } });
    } else if (brandId) {
        andConditions.push({ brandId });
    }

    if (brandSlug) andConditions.push({ brand: { slug: brandSlug } });
    if (sellerEmail) andConditions.push({ sellerEmail });

    if (priceRangesArray.length > 0 && rangeConditions.length > 0) {
        andConditions.push({ OR: rangeConditions });
    } else if (minPrice || maxPrice) {
        const priceCondition: any = {};
        if (minPrice) priceCondition.gte = Number(minPrice);
        if (maxPrice) priceCondition.lte = Number(maxPrice);
        andConditions.push({ price: priceCondition });
    }

    if (inStock === "true") andConditions.push({ stock: { gt: 0 } });

    if (sale === "true") {
        andConditions.push({
            OR: [
                { discount: { gt: 0 } },
                { discountPrice: { not: null } }
            ]
        });
    }

    if (featured === "true") {
        andConditions.push({ isFeatured: true });
    }

    if (minRating) {
        // Filter by average rating: include products whose avg review rating >= minRating
        andConditions.push({
            reviews: {
                some: {
                    rating: { gte: Number(minRating) }
                }
            }
        });
    }

    if (Object.keys(filterData).length > 0) {
        andConditions.push({
            AND: Object.keys(filterData).map(key => ({
                [key]: { equals: (filterData as any)[key] }
            }))
        });
    }

    const whereConditions: Prisma.ProductWhereInput = andConditions.length > 0 ? { AND: andConditions } : {};

    const result = await prisma.product.findMany({
        skip,
        take: limit,
        where: whereConditions,
        orderBy: {
            [safeSortBy]: sortOrder
        },
        include: {
            category: true,
            brand: true,
            variants: {
                select: {
                    id: true,
                    size: true,
                    stock: true
                }
            },
            seller: {
                select: {
                    id: true,
                    name: true,
                    storeName: true,
                    email: true,
                    profilePhoto: true
                }
            },
            reviews: {
                select: {
                    rating: true
                }
            }
        }
    });

    const total = await prisma.product.count({
        where: whereConditions
    });

    return {
        meta: {
            page,
            limit,
            total
        },
        data: result
    };
};

const getProductById = async (idOrSlug: string) => {
    const result = await prisma.product.findFirst({
        where: { 
            OR: [
                { id: idOrSlug },
                { slug: idOrSlug }
            ],
            isDeleted: false 
        },
        include: {
            category: true,
            subCategory: true,
            childCategory: true,
            brand: true,
            variants: true,
            approval: true,
            seller: {
                select: {
                    id: true,
                    name: true,
                    storeName: true,
                    email: true,
                    profilePhoto: true,
                    isApproved: true,
                    autoApproveProducts: true,
                    trustScore: true,
                }
            },
            reviews: {
                include: {
                    customer: {
                        select: {
                            name: true,
                            profilePhoto: true
                        }
                    }
                }
            }
        }
    });

    if (!result) {
        throw new ApiError(httpStatus.NOT_FOUND, "Product not found");
    }

    // Fire-and-forget view signal for the "Top/Trending" homepage rail.
    // Deliberately not awaited and swallowed on failure so it never affects the
    // product detail response.
    prisma.product
        .update({ where: { id: result.id }, data: { viewCount: { increment: 1 } } })
        .catch(() => { /* signal only; ignore failures */ });

    return result;
};

const updateProduct = async (id: string, user: IJWTPayload, req: Request) => {
    const product = await prisma.product.findUniqueOrThrow({
        where: { id, isDeleted: false }
    });

    // Only the seller who owns the product or admin can update
    if (user.role !== "ADMIN" && product.sellerEmail !== user.email) {
        throw new ApiError(httpStatus.FORBIDDEN, "You can only update your own products!");
    }

    const files = req.files as Express.Multer.File[];
    const uploadedImages: string[] = [];
    if (files && files.length > 0) {
        for (const file of files) {
            const uploadResult = await fileUploader.uploadToCloudinary(file);
            if (uploadResult?.secure_url) {
                uploadedImages.push(uploadResult.secure_url);
            }
        }
    }

    const hasValue = (value: unknown) => value !== undefined && value !== null && value !== "";
    const toOptionalString = (value: unknown) => {
        if (!hasValue(value)) return undefined;
        const next = String(value).trim();
        return next || undefined;
    };

    let existingImages: string[] | undefined;
    if (hasValue(req.body.existingImages)) {
        try {
            const parsed = typeof req.body.existingImages === "string"
                ? JSON.parse(req.body.existingImages)
                : req.body.existingImages;
            if (Array.isArray(parsed)) {
                existingImages = parsed.filter((img) => typeof img === "string" && img.trim().length > 0);
            }
        } catch {
            throw new ApiError(httpStatus.BAD_REQUEST, "Invalid existingImages format");
        }
    }

    const requestedStatus = toOptionalString(req.body.status) as ProductStatus | undefined;
    if (requestedStatus && !Object.values(ProductStatus).includes(requestedStatus)) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Invalid product status");
    }

    let seoKeywords: string[] | undefined;
    if (hasValue(req.body.seoKeywords)) {
        try {
            const parsed = typeof req.body.seoKeywords === "string"
                ? JSON.parse(req.body.seoKeywords)
                : req.body.seoKeywords;
            if (Array.isArray(parsed)) {
                seoKeywords = parsed.map((k) => String(k).trim()).filter(Boolean);
            } else {
                throw new Error("Invalid SEO keywords");
            }
        } catch {
            throw new ApiError(httpStatus.BAD_REQUEST, "Invalid seoKeywords format");
        }
    }

    const nextPrice = req.body.price !== undefined && req.body.price !== null && req.body.price !== ""
        ? Number(req.body.price)
        : Number(product.price);
    if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Regular price must be a positive number");
    }

    const hasDiscountPrice = req.body.discountPrice !== undefined && req.body.discountPrice !== null && req.body.discountPrice !== "";
    const hasRemoveDiscountPrice = req.body.discountPrice === null || req.body.discountPrice === "null";
    let nextDiscountPrice: number | null = product.discountPrice ?? null;

    if (hasRemoveDiscountPrice) {
        nextDiscountPrice = null;
    } else if (hasDiscountPrice) {
        const parsedDiscountPrice = Number(req.body.discountPrice);
        if (!Number.isFinite(parsedDiscountPrice) || parsedDiscountPrice <= 0) {
            throw new ApiError(httpStatus.BAD_REQUEST, "Discount price must be a positive number");
        }
        nextDiscountPrice = parsedDiscountPrice;
    }

    if (nextDiscountPrice !== null && nextDiscountPrice >= nextPrice) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Discount price must be lower than regular price");
    }

    const updateData: Prisma.ProductUpdateInput = {};
    if (hasValue(req.body.name)) updateData.name = String(req.body.name).trim();

    if (hasValue(req.body.slug)) {
        const baseSlug = generateSlug(String(req.body.slug));
        let slug = baseSlug;
        let slugSuffix = 1;
        while (true) {
            const existing = await prisma.product.findUnique({ where: { slug } });
            if (!existing || existing.id === id) break;
            slug = `${baseSlug}-${slugSuffix++}`;
        }
        updateData.slug = slug;
    }

    if (hasValue(req.body.shortDescription)) updateData.shortDescription = toOptionalString(req.body.shortDescription);
    if (hasValue(req.body.description)) updateData.description = String(req.body.description).trim();
    if (hasValue(req.body.price)) updateData.price = Number(req.body.price);
    if (hasRemoveDiscountPrice) {
        updateData.discountPrice = null;
    } else if (hasDiscountPrice) {
        updateData.discountPrice = Number(req.body.discountPrice);
    }

    if (nextDiscountPrice !== null) {
        updateData.discount = Math.round(((nextPrice - nextDiscountPrice) / nextPrice) * 100);
    } else if (hasValue(req.body.discount)) {
        updateData.discount = Number(req.body.discount);
    }
    if (hasValue(req.body.sku)) updateData.sku = toOptionalString(req.body.sku);
    if (hasValue(req.body.stock)) updateData.stock = Number(req.body.stock);
    // Resolve dynamic category hierarchy for updates
    if (hasValue(req.body.categoryId) || hasValue(req.body.subCategoryId) || hasValue(req.body.childCategoryId)) {
        let resolvedCategoryId: string | null = toOptionalString(req.body.categoryId) || null;
        let resolvedSubCategoryId: string | null = toOptionalString(req.body.subCategoryId) || null;
        let resolvedChildCategoryId: string | null = toOptionalString(req.body.childCategoryId) || null;

        if (resolvedChildCategoryId) {
            const childCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedChildCategoryId } });
            resolvedSubCategoryId = childCat.parentId;
            if (resolvedSubCategoryId) {
                const subCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedSubCategoryId } });
                resolvedCategoryId = subCat.parentId;
            }
        } else if (resolvedSubCategoryId) {
            const subCat = await prisma.category.findUniqueOrThrow({ where: { id: resolvedSubCategoryId } });
            resolvedCategoryId = subCat.parentId;
        } else if (resolvedCategoryId) {
            await prisma.category.findUniqueOrThrow({ where: { id: resolvedCategoryId } });
        }

        (updateData as any).categoryId = resolvedCategoryId;
        (updateData as any).subCategoryId = resolvedSubCategoryId;
        (updateData as any).childCategoryId = resolvedChildCategoryId;
    }
    if (hasValue(req.body.brandId)) (updateData as any).brandId = toOptionalString(req.body.brandId);
    if (hasValue(req.body.seoTitle)) updateData.seoTitle = toOptionalString(req.body.seoTitle);
    if (hasValue(req.body.seoDescription)) updateData.seoDescription = toOptionalString(req.body.seoDescription);
    if (seoKeywords !== undefined) updateData.seoKeywords = seoKeywords;
    if (req.body.shippingCost !== undefined && req.body.shippingCost !== '') {
        updateData.shippingCost = req.body.shippingCost === 'null' ? null : Number(req.body.shippingCost);
    }

    if (existingImages !== undefined || uploadedImages.length > 0) {
        updateData.images = [...(existingImages || []), ...uploadedImages];
    }

    if (requestedStatus) {
        if (requestedStatus === ProductStatus.PENDING) {
            const sellerProfile = await prisma.seller.findUnique({ where: { email: product.sellerEmail } });
            const shouldAutoPublish = !!sellerProfile?.isApproved && !!sellerProfile?.autoApproveProducts;
            updateData.status = shouldAutoPublish ? ProductStatus.PUBLISHED : ProductStatus.PENDING;
            updateData.isPublished = shouldAutoPublish;

            const result = await prisma.$transaction(async (tnx) => {
                const updated = await tnx.product.update({
                    where: { id },
                    data: updateData,
                    include: {
                        category: true,
                        seller: true
                    }
                });

                if (shouldAutoPublish) {
                    await tnx.productApproval.upsert({
                        where: { productId: id },
                        create: {
                            productId: id,
                            status: 'APPROVED',
                            reviewedBy: 'system:auto-approve',
                            reviewNote: 'Auto-approved: trusted seller',
                            reviewedAt: new Date(),
                            submittedAt: new Date(),
                        },
                        update: {
                            status: 'APPROVED',
                            reviewedBy: 'system:auto-approve',
                            reviewNote: 'Auto-approved: trusted seller',
                            reviewedAt: new Date(),
                            submittedAt: new Date(),
                        }
                    });
                    await tnx.productApprovalHistory.create({
                        data: {
                            productId: id,
                            status: 'APPROVED',
                            reviewedBy: 'system:auto-approve',
                            reviewNote: 'Auto-approved: trusted seller',
                        }
                    });
                } else {
                    await tnx.productApproval.upsert({
                        where: { productId: id },
                        create: {
                            productId: id,
                            status: 'PENDING',
                            submittedAt: new Date(),
                        },
                        update: {
                            status: 'PENDING',
                            reviewedBy: null,
                            reviewNote: null,
                            reviewedAt: null,
                            submittedAt: new Date(),
                        }
                    });
                }

                return updated;
            });

            return result;
        }

        updateData.status = requestedStatus;
        updateData.isPublished = requestedStatus === ProductStatus.PUBLISHED;
    }

    const result = await prisma.product.update({
        where: { id },
        data: updateData,
        include: {
            category: true,
            seller: true
        }
    });

    return result;
};

const deleteProduct = async (id: string, user: IJWTPayload) => {
    const product = await prisma.product.findUniqueOrThrow({
        where: { id }
    });

    // Only the seller who owns the product or admin can delete
    if (user.role !== "ADMIN" && product.sellerEmail !== user.email) {
        throw new ApiError(httpStatus.FORBIDDEN, "You can only delete your own products!");
    }

    const result = await prisma.product.update({
        where: { id },
        data: { isDeleted: true }
    });

    return result;
};

// ===================== SELLER PRODUCTS =====================

const getSellerProducts = async (sellerEmail: string, params: any, options: IOptions) => {
    const { page, limit, skip, sortBy, sortOrder } = paginationHelper.calculatePagination(options);
    const { searchTerm, status, categoryId, inStock } = params;

    const andConditions: Prisma.ProductWhereInput[] = [
        { sellerEmail },
        { isDeleted: false }
    ];

    if (searchTerm) {
        andConditions.push({
            OR: productSearchableFields.map(field => ({
                [field]: { contains: searchTerm, mode: "insensitive" }
            }))
        });
    }
    if (status) andConditions.push({ status: status as ProductStatus });
    if (categoryId) andConditions.push({ categoryId });
    if (inStock === "true") andConditions.push({ stock: { gt: 0 } });

    const where: Prisma.ProductWhereInput = { AND: andConditions };

    const [data, total] = await Promise.all([
        prisma.product.findMany({
            where,
            skip,
            take: limit,
            orderBy: { [sortBy || "createdAt"]: sortOrder || "desc" },
            include: {
                category: true,
                subCategory: true,
                brand: true,
                variants: true,
                approval: true,
                _count: { select: { reviews: true, orderItems: true } }
            }
        }),
        prisma.product.count({ where })
    ]);

    return { meta: { page, limit, total }, data };
};

// ===================== VARIANTS =====================

const createVariant = async (productId: string, user: IJWTPayload, payload: ProductVariantMutationPayload) => {
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    if (user.role !== "ADMIN" && product.sellerEmail !== user.email) {
        throw new ApiError(httpStatus.FORBIDDEN, "You can only add variants to your own products");
    }
    if (payload.stock === undefined) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Variant stock is required");
    }
    const sku = payload.sku || `VAR-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    return prisma.productVariant.create({
        data: { ...payload, sku, productId }
    });
};

const updateVariant = async (variantId: string, productId: string, user: IJWTPayload, payload: ProductVariantMutationPayload) => {
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    if (user.role !== "ADMIN" && product.sellerEmail !== user.email) {
        throw new ApiError(httpStatus.FORBIDDEN, "You can only update variants of your own products");
    }
    return prisma.productVariant.update({ where: { id: variantId }, data: payload });
};

const deleteVariant = async (variantId: string, productId: string, user: IJWTPayload) => {
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    if (user.role !== "ADMIN" && product.sellerEmail !== user.email) {
        throw new ApiError(httpStatus.FORBIDDEN, "You can only delete variants of your own products");
    }
    return prisma.productVariant.delete({ where: { id: variantId } });
};

// ===================== REVIEW =====================

const createReview = async (user: IJWTPayload, payload: { rating: number; comment?: string; productId: string }) => {
    // Verify product exists
    await prisma.product.findUniqueOrThrow({
        where: { id: payload.productId, isDeleted: false }
    });

    const result = await prisma.review.create({
        data: {
            rating: payload.rating,
            comment: payload.comment,
            productId: payload.productId,
            customerEmail: user.email
        },
        include: {
            customer: {
                select: {
                    name: true,
                    profilePhoto: true
                }
            }
        }
    });

    return result;
};

const getProductReviews = async (productId: string) => {
    const result = await prisma.review.findMany({
        where: { productId },
        include: {
            customer: {
                select: {
                    name: true,
                    profilePhoto: true
                }
            }
        },
        orderBy: { createdAt: "desc" }
    });
    return result;
};

// ===================== HOMEPAGE SIGNAL RAILS =====================

// Reusable include shape for product card payloads.
const PRODUCT_CARD_INCLUDE = {
    category: { select: { id: true, name: true, slug: true } },
    brand: { select: { id: true, name: true, slug: true } },
    variants: { select: { id: true, size: true, color: true, stock: true, price: true } },
    seller: { select: { id: true, storeName: true } },
    reviews: { select: { rating: true } },
} as const;

// Active, in-window flash sales joined to their product. Drives the Flash Deals
// rail with real salePrice / soldCount / quantity — no fabricated percentages.
const getActiveFlashSales = async () => {
    const now = new Date();
    return prisma.flashSale.findMany({
        where: {
            isActive: true,
            startTime: { lte: now },
            endTime: { gte: now },
            product: { isDeleted: false, isPublished: true },
        },
        include: { product: { include: PRODUCT_CARD_INCLUDE } },
        orderBy: { endTime: "asc" },
    });
};

// Best sellers ranked by real order-item quantity. Returns an empty array when
// there are no paid orders yet — the homepage then falls back to another signal.
const getBestSellers = async (limit = 8) => {
    const ranked = await prisma.orderItem.groupBy({
        by: ["productId"],
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: limit * 2,
    });
    const ids = ranked.map((r) => r.productId);
    if (ids.length === 0) return [];

    const products = await prisma.product.findMany({
        where: { id: { in: ids }, isDeleted: false, isPublished: true },
        include: PRODUCT_CARD_INCLUDE,
    });
    const sumById = new Map(ranked.map((r) => [r.productId, r._sum.quantity ?? 0]));
    return products
        .map((p) => ({ ...p, soldCount: sumById.get(p.id) ?? 0 }))
        .sort((a, b) => (b as any).soldCount - (a as any).soldCount)
        .slice(0, limit);
};

// Admin-only: toggle the featured flag used by the Featured Products rail.
const setFeatured = async (id: string, isFeatured: boolean) => {
    return prisma.product.update({
        where: { id },
        data: { isFeatured },
        select: { id: true, isFeatured: true },
    });
};

export const ProductService = {
    // Category
    createCategory,
    getAllCategories,
    getCategoryById,
    updateCategory,
    deleteCategory,
    getCategoryTree,
    getSubcategories,
    // Brand
    createBrand,
    getAllBrands,
    getBrandById,
    updateBrand,
    deleteBrand,
    // Product
    createProduct,
    getAllProducts,
    getSellerProducts,
    getProductById,
    updateProduct,
    deleteProduct,
    // Variants
    createVariant,
    updateVariant,
    deleteVariant,
    // Review
    createReview,
    getProductReviews,
    // Homepage signal rails
    getActiveFlashSales,
    getBestSellers,
    setFeatured
}
