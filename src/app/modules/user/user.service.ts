import { Request } from "express";
import { prisma } from "../../shared/prisma";
import bcrypt from "bcryptjs";
import { fileUploader } from "../../helper/fileUploader";
import { IOptions, paginationHelper } from "../../helper/paginationHelper";
import { Prisma, UserRole, UserStatus, SellerMembershipRole, SellerMembershipStatus, StoreStatus } from "@prisma/client";
import { userSearchableFields } from "./user.constant";
import { IJWTPayload } from "../../types/common";
import config from "../../../config";
import ApiError from "../../errors/ApiError";
import httpStatus from "http-status";
import { jwtHelper } from "../../helper/jwtHelper";
import { Secret } from "jsonwebtoken";
import { PORTAL_CONFIG, generateOpaqueToken, hashToken, signPortalTokens } from "../../shared/portalAuth";
import { getClientMeta } from "../../shared/portalAuth";

const slugify = (input: string): string => {
    return (
        input
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/(^-|-$)/g, "") || "store"
    );
};

const createCustomer = async (req: Request) => {

    if (req.file) {
        const uploadResult = await fileUploader.uploadToCloudinary(req.file)
        req.body.customer.profilePhoto = uploadResult?.secure_url
    }

    const hashPassword = await bcrypt.hash(req.body.password, Number(config.salt_round));

    const result = await prisma.$transaction(async (tnx) => {
        await tnx.user.create({
            data: {
                email: req.body.customer.email,
                password: hashPassword,
                role: UserRole.CUSTOMER
            }
        });

        return await tnx.customer.create({
            data: req.body.customer
        })
    })

    return result;
}

const createSeller = async (req: Request) => {

    const file = req.file;

    if (file) {
        const uploadToCloudinary = await fileUploader.uploadToCloudinary(file);
        req.body.seller.profilePhoto = uploadToCloudinary?.secure_url
    }

    const hashedPassword: string = await bcrypt.hash(req.body.password, Number(config.salt_round))
    const email = req.body.seller.email.trim().toLowerCase();
    const contactNumber = req.body.seller.contactNumber.replace(/\D/g, "");

    const verifiedEmail = await prisma.emailVerification.findUnique({ where: { email } });
    if (!verifiedEmail?.verifiedAt) {
        throw new ApiError(httpStatus.BAD_REQUEST, "Please verify your email before opening a seller account.");
    }

    req.body.seller.email = email;
    req.body.seller.contactNumber = contactNumber;
    req.body.seller.isPhoneVerified = false;

    const userData = {
        email,
        name: req.body.seller.name,
        password: hashedPassword,
        role: UserRole.SELLER
    }

    const sessionId = generateOpaqueToken(16);
    const meta = getClientMeta(req);

    const result = await prisma.$transaction(async (transactionClient) => {
        const createdUser = await transactionClient.user.create({
            data: userData
        });

        const createdSellerData = await transactionClient.seller.create({
            data: req.body.seller
        });

        await transactionClient.sellerProfile.upsert({
            where: { userId: createdUser.id },
            update: {},
            create: {
                userId: createdUser.id,
                legalName: req.body.seller.name,
                businessEmail: email,
                phone: contactNumber,
            },
        });

        // Create the Store + active OWNER membership so the new seller can
        // sign in through Seller Center immediately.
        const baseSlug = slugify(req.body.seller.storeName);
        const slugMatch = await transactionClient.store.findUnique({ where: { slug: baseSlug } });
        const slug = slugMatch ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

        const store = await transactionClient.store.create({
            data: {
                name: req.body.seller.storeName.trim(),
                slug,
                description: req.body.seller.storeDescription?.trim() || null,
                status: StoreStatus.PENDING,
                legacySellerId: createdSellerData.id,
                legacySellerEmail: email,
            },
        });

        await transactionClient.sellerMembership.create({
            data: {
                userId: createdUser.id,
                storeId: store.id,
                role: SellerMembershipRole.OWNER,
                status: SellerMembershipStatus.ACTIVE,
                permissions: ["*"],
            },
        });

        // Issue portal tokens + a session so registration is an auto-login.
        const { accessToken, refreshToken } = signPortalTokens("seller", {
            portal: "seller",
            sid: sessionId,
            userId: createdUser.id,
            email: email,
            storeId: store.id,
            membershipRole: SellerMembershipRole.OWNER,
        });

        await transactionClient.sellerSession.create({
            data: {
                id: sessionId,
                userId: createdUser.id,
                activeStoreId: store.id,
                refreshTokenHash: hashToken(refreshToken),
                ipAddress: meta.ipAddress,
                userAgent: meta.userAgent,
                expiresAt: new Date(Date.now() + PORTAL_CONFIG.seller.refreshMaxAgeMs),
            },
        });

        await transactionClient.emailVerification.delete({ where: { email } }).catch(() => {});

        return { createdUser, createdSellerData, store, accessToken, refreshToken };
    });

    return {
        seller: result.createdSellerData,
        store: result.store,
        sessionId,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken
    };
};

const createAdmin = async (req: Request) => {

    const file = req.file;

    if (file) {
        const uploadToCloudinary = await fileUploader.uploadToCloudinary(file);
        req.body.admin.profilePhoto = uploadToCloudinary?.secure_url
    }

    const hashedPassword: string = await bcrypt.hash(req.body.password, Number(config.salt_round))

    const userData = {
        email: req.body.admin.email,
        password: hashedPassword,
        role: UserRole.ADMIN
    }

    const result = await prisma.$transaction(async (transactionClient) => {
        await transactionClient.user.create({
            data: userData
        });

        const createdAdminData = await transactionClient.admin.create({
            data: req.body.admin
        });

        return createdAdminData;
    });

    return result;
};

const getAllFromDB = async (params: any, options: IOptions) => {
    const { page, limit, skip, sortBy, sortOrder } = paginationHelper.calculatePagination(options)
    const { searchTerm, ...filterData } = params;

    const andConditions: Prisma.UserWhereInput[] = [];

    if (searchTerm) {
        andConditions.push({
            OR: userSearchableFields.map(field => ({
                [field]: {
                    contains: searchTerm,
                    mode: "insensitive"
                }
            }))
        })
    }

    if (Object.keys(filterData).length > 0) {
        andConditions.push({
            AND: Object.keys(filterData).map(key => ({
                [key]: {
                    equals: (filterData as any)[key]
                }
            }))
        })
    }

    const whereConditions: Prisma.UserWhereInput = andConditions.length > 0 ? {
        AND: andConditions
    } : {}

    const result = await prisma.user.findMany({
        skip,
        take: limit,
        where: whereConditions,
        orderBy: {
            [sortBy]: sortOrder
        },
        select: {
            id: true,
            email: true,
            role: true,
            status: true,
            name: true,
            createdAt: true,
            updatedAt: true,
            admin: {
                select: {
                    name: true,
                    email: true
                }
            },
            customer: {
                select: {
                    name: true,
                    email: true
                }
            },
            seller: {
                select: {
                    name: true,
                    email: true
                }
            }
        }
    });

    const total = await prisma.user.count({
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
}

const getMyProfile = async (user: IJWTPayload) => {
    const userInfo = await prisma.user.findUniqueOrThrow({
        where: {
            email: user.email,
            status: UserStatus.ACTIVE
        },
        select: {
            id: true,
            email: true,
            role: true,
            status: true
        }
    })

    let profileData;

    if (userInfo.role === UserRole.CUSTOMER) {
        profileData = await prisma.customer.findUnique({
            where: {
                email: userInfo.email
            }
        })
    }
    else if (userInfo.role === UserRole.SELLER) {
        profileData = await prisma.seller.findUnique({
            where: {
                email: userInfo.email
            }
        })
    }
    else if (userInfo.role === UserRole.ADMIN) {
        profileData = await prisma.admin.findUnique({
            where: {
                email: userInfo.email
            }
        })
    }

    return {
        ...userInfo,
        ...profileData
    };

};

const changeProfileStatus = async (id: string, payload: { status: UserStatus }) => {
    await prisma.user.findUniqueOrThrow({
        where: {
            id
        }
    })

    const updateUserStatus = await prisma.user.update({
        where: {
            id
        },
        data: payload
    })

    return updateUserStatus;
};

const updateMyProfile = async (user: IJWTPayload, req: Request) => {
    const userInfo = await prisma.user.findUniqueOrThrow({
        where: {
            email: user?.email,
            status: UserStatus.ACTIVE
        }
    });

    const file = req.file;
    if (file) {
        const uploadToCloudinary = await fileUploader.uploadToCloudinary(file);
        req.body.profilePhoto = uploadToCloudinary?.secure_url;
    }

    let profileInfo;

    if (userInfo.role === UserRole.ADMIN) {
        profileInfo = await prisma.admin.update({
            where: {
                email: userInfo.email
            },
            data: req.body
        })
    }
    else if (userInfo.role === UserRole.SELLER) {
        profileInfo = await prisma.seller.update({
            where: {
                email: userInfo.email
            },
            data: req.body
        })
    }
    else if (userInfo.role === UserRole.CUSTOMER) {
        profileInfo = await prisma.customer.update({
            where: {
                email: userInfo.email
            },
            data: req.body
        })
    }

    return { ...profileInfo };
}

export const UserService = {
    createCustomer,
    createSeller,
    createAdmin,
    getAllFromDB,
    getMyProfile,
    changeProfileStatus,
    updateMyProfile
}
