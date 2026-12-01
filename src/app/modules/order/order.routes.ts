import express from 'express';
import { OrderController } from './order.controller';
import auth from '../../middlewares/auth';
import { UserRole } from '@prisma/client';
import validateRequest from '../../middlewares/validateRequest';
import { OrderValidation } from './order.validation';
import requireApprovedSeller from '../../middlewares/requireApprovedSeller';

const router = express.Router();

// Customer creates order from cart
router.post(
    '/',
    auth(UserRole.CUSTOMER),
    validateRequest(OrderValidation.createOrderValidationSchema),
    OrderController.createOrder
);

router.get(
    '/shipping-quote',
    auth(UserRole.CUSTOMER),
    OrderController.getShippingQuote
);

// Customer gets their own orders
router.get(
    '/my-orders',
    auth(UserRole.CUSTOMER),
    OrderController.getMyOrders
);

// Seller views their orders  ← MUST be before /:id
router.get(
    '/seller-orders',
    auth(UserRole.SELLER),
    requireApprovedSeller,
    OrderController.getSellerOrders
);

// Admin gets all orders
router.get(
    '/',
    auth(UserRole.ADMIN),
    OrderController.getAllOrders
);

// Customer or Admin gets order by id
router.get(
    '/:id',
    auth(UserRole.CUSTOMER, UserRole.ADMIN, UserRole.SELLER),
    requireApprovedSeller,
    OrderController.getOrderById
);

// Admin or Seller updates order status
router.patch(
    '/:id/status',
    auth(UserRole.ADMIN, UserRole.SELLER),
    requireApprovedSeller,
    validateRequest(OrderValidation.updateOrderStatusValidationSchema),
    OrderController.updateOrderStatus
);

// Customer cancels their own order
router.patch(
    '/:id/cancel',
    auth(UserRole.CUSTOMER),
    OrderController.cancelOrder
);

// Seller / Admin adds or updates shipment tracking
router.post(
    '/:id/shipment',
    auth(UserRole.ADMIN, UserRole.SELLER),
    requireApprovedSeller,
    validateRequest(OrderValidation.addShipmentValidationSchema),
    OrderController.addShipment
);

export const orderRoutes = router;
