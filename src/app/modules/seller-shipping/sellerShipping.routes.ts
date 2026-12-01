import express from 'express';
import auth from '../../middlewares/auth';
import { UserRole } from '@prisma/client';
import { SellerShippingController } from './sellerShipping.controller';
import requireApprovedSeller from '../../middlewares/requireApprovedSeller';

const router = express.Router();

// Public: get rules for a specific seller (used on product pages)
router.get('/public/:sellerEmail', SellerShippingController.getPublicRules);

// Seller-only: manage own rules
router.get('/', auth(UserRole.SELLER), requireApprovedSeller, SellerShippingController.getMyRules);
router.post('/', auth(UserRole.SELLER), requireApprovedSeller, SellerShippingController.upsertRule);
router.delete('/:id', auth(UserRole.SELLER), requireApprovedSeller, SellerShippingController.deleteRule);

export const SellerShippingRoutes = router;
