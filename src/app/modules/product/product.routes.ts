import express from 'express';
import { ProductController } from './product.controller';
import auth from '../../middlewares/auth';
import { UserRole } from '@prisma/client';
import validateRequest from '../../middlewares/validateRequest';
import { ProductValidation } from './product.validation';
import { fileUploader } from '../../helper/fileUploader';
import requireApprovedSeller from '../../middlewares/requireApprovedSeller';

const router = express.Router();

// ===================== CATEGORY ROUTES =====================

router.get('/categories/tree', ProductController.getCategoryTree);
router.get('/categories/:parentId/subcategories', ProductController.getSubcategories);

router.post(
    '/categories',
    auth(UserRole.ADMIN),
    fileUploader.upload.single('image'),
    (req, res, next) => {
        if (req.body.parentId === 'null' || req.body.parentId === '') {
            req.body.parentId = null;
        }
        next();
    },
    validateRequest(ProductValidation.createCategoryValidationSchema),
    ProductController.createCategory
);

router.get('/categories', ProductController.getAllCategories);
router.get('/categories/:id', ProductController.getCategoryById);

router.patch(
    '/categories/:id',
    auth(UserRole.ADMIN),
    fileUploader.upload.single('image'),
    (req, res, next) => {
        if (req.body.parentId === 'null' || req.body.parentId === '') {
            req.body.parentId = null;
        }
        next();
    },
    validateRequest(ProductValidation.updateCategoryValidationSchema),
    ProductController.updateCategory
);

router.delete('/categories/:id', auth(UserRole.ADMIN), ProductController.deleteCategory);

// ===================== BRAND ROUTES =====================

router.post(
    '/brands',
    auth(UserRole.ADMIN),
    validateRequest(ProductValidation.createBrandValidationSchema),
    ProductController.createBrand
);

router.get('/brands', ProductController.getAllBrands);
router.get('/brands/:id', ProductController.getBrandById);

router.patch(
    '/brands/:id',
    auth(UserRole.ADMIN),
    validateRequest(ProductValidation.updateBrandValidationSchema),
    ProductController.updateBrand
);

router.delete('/brands/:id', auth(UserRole.ADMIN), ProductController.deleteBrand);

// ===================== PRODUCT ROUTES =====================

router.get(
    '/my-products',
    auth(UserRole.SELLER, UserRole.ADMIN),
    requireApprovedSeller,
    ProductController.getSellerProducts
);

router.post(
    '/',
    auth(UserRole.SELLER, UserRole.ADMIN),
    requireApprovedSeller,
    fileUploader.upload.array('images', 10),
    ProductController.createProduct
);

router.get(
    '/admin/all',
    auth(UserRole.ADMIN),
    ProductController.adminGetAllProducts
);

// ── Homepage signal rails ── declared before "/:id" so they are not captured as product ids.
router.get('/flash-sales', ProductController.getActiveFlashSales);
router.get('/best-sellers', ProductController.getBestSellers);

router.get('/', ProductController.getAllProducts);
router.get('/:id', ProductController.getProductById);

router.patch(
    '/:id/featured',
    auth(UserRole.ADMIN),
    ProductController.toggleFeatured
);

router.patch(
    '/:id',
    auth(UserRole.SELLER, UserRole.ADMIN),
    requireApprovedSeller,
    fileUploader.upload.array('images', 10),
    ProductController.updateProduct
);

router.delete('/:id', auth(UserRole.SELLER, UserRole.ADMIN), requireApprovedSeller, ProductController.deleteProduct);

// ===================== VARIANT ROUTES =====================

router.post('/:id/variants', auth(UserRole.SELLER, UserRole.ADMIN), requireApprovedSeller, ProductController.createVariant);
router.patch('/:id/variants/:variantId', auth(UserRole.SELLER, UserRole.ADMIN), requireApprovedSeller, ProductController.updateVariant);
router.delete('/:id/variants/:variantId', auth(UserRole.SELLER, UserRole.ADMIN), requireApprovedSeller, ProductController.deleteVariant);

// ===================== REVIEW ROUTES =====================

router.post(
    '/reviews',
    auth(UserRole.CUSTOMER),
    validateRequest(ProductValidation.createReviewValidationSchema),
    ProductController.createReview
);

router.get('/:productId/reviews', ProductController.getProductReviews);

export const productRoutes = router;
