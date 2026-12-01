import { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import { StoreStatus, UserRole } from "@prisma/client";
import ApiError from "../errors/ApiError";
import { prisma } from "../shared/prisma";

/**
 * Applies after `auth(...)` / `requireSellerPortal(...)`.
 * Sellers (and seller employees) must belong to an APPROVED, non-deleted Store
 * before they can manage products, orders, shipping, or payouts.
 */
const requireApprovedSeller = async (req: Request, _: Response, next: NextFunction) => {
    try {
        if (req.user?.role !== UserRole.SELLER && req.portalContext?.portal !== "seller") {
            return next();
        }

        if (req.portalContext?.portal === "seller") {
            if (req.portalContext.storeStatus !== StoreStatus.APPROVED) {
                throw new ApiError(
                    httpStatus.FORBIDDEN,
                    "Your seller application is pending approval. Store management is unavailable until approval."
                );
            }
            return next();
        }

        const seller = await prisma.seller.findUnique({
            where: { email: req.user!.email },
            select: { isApproved: true, isDeleted: true }
        });

        if (!seller || seller.isDeleted || !seller.isApproved) {
            throw new ApiError(
                httpStatus.FORBIDDEN,
                "Your seller application is pending approval. Store management is unavailable until approval."
            );
        }

        next();
    } catch (error) {
        next(error);
    }
};

export default requireApprovedSeller;
