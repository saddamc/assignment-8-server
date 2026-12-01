import { Request, Response } from "express";
import catchAsync from "../../shared/catchAsync";
import { OrderService } from "./order.service";
import sendResponse from "../../shared/sendResponse";
import httpStatus from "http-status";
import pick from "../../helper/pick";
import { getParamAsString } from "../../helper/getParam";

const createOrder = catchAsync(async (req: Request, res: Response) => {
    const user = req.user!;
    const result = await OrderService.createOrder(user, req.body);

    sendResponse(res, {
        statusCode: 201,
        success: true,
        message: "Order created successfully!",
        data: result
    });
});

const getShippingQuote = catchAsync(async (req: Request, res: Response) => {
    const user = req.user!;
    const result = await OrderService.getShippingQuote(user, {
        addressId: typeof req.query.addressId === 'string' ? req.query.addressId : undefined,
        country: typeof req.query.country === 'string' ? req.query.country : undefined,
        state: typeof req.query.state === 'string' ? req.query.state : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        postalCode: typeof req.query.postalCode === 'string' ? req.query.postalCode : undefined,
        line1: typeof req.query.line1 === 'string' ? req.query.line1 : undefined,
        shippingAddress: typeof req.query.shippingAddress === 'string' ? req.query.shippingAddress : undefined,
    });

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: 'Shipping quote retrieved successfully!',
        data: result
    });
});

const getMyOrders = catchAsync(async (req: Request, res: Response) => {
    const user = req.user!;
    const options = pick(req.query, ["page", "limit", "sortBy", "sortOrder"]);

    const result = await OrderService.getMyOrders(user, options);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Orders retrieved successfully!",
        meta: result.meta,
        data: result.data
    });
});

const getOrderById = catchAsync(async (req: Request, res: Response) => {
    const id = getParamAsString(req.params.id, "id");
    const user = req.user!;
    const result = await OrderService.getOrderById(id, user);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Order retrieved successfully!",
        data: result
    });
});

const getAllOrders = catchAsync(async (req: Request, res: Response) => {
    const options = pick(req.query, ["page", "limit", "sortBy", "sortOrder"]);
    const filters = pick(req.query, ["status", "paymentStatus"]);

    const result = await OrderService.getAllOrders(options, filters);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "All orders retrieved successfully!",
        meta: result.meta,
        data: result.data
    });
});

const updateOrderStatus = catchAsync(async (req: Request, res: Response) => {
    const id = getParamAsString(req.params.id, "id");
    const result = await OrderService.updateOrderStatus(req.user!, id, req.body);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Order status updated successfully!",
        data: result
    });
});

const cancelOrder = catchAsync(async (req: Request, res: Response) => {
    const result = await OrderService.cancelOrder(req.user!, req.params.id as string);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Order cancelled', data: result });
});

const getSellerOrders = catchAsync(async (req: Request, res: Response) => {
    const options = pick(req.query, ['page', 'limit', 'sortBy', 'sortOrder']);
    const result = await OrderService.getSellerOrders(req.user!, options);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Seller orders fetched', meta: result.meta, data: result.data });
});

const addShipment = catchAsync(async (req: Request, res: Response) => {
    const id = getParamAsString(req.params.id, "id");
    const result = await OrderService.addShipment(req.user!, id, req.body);
    sendResponse(res, { statusCode: httpStatus.OK, success: true, message: 'Shipment updated', data: result });
});

export const OrderController = {
    createOrder,
    getShippingQuote,
    getMyOrders,
    getOrderById,
    getAllOrders,
    updateOrderStatus,
    cancelOrder,
    getSellerOrders,
    addShipment,
}

