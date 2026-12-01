import { IJWTPayload } from "./common";

export interface IPortalContext {
    portal: "customer" | "seller" | "admin";
    sessionId: string;
    userId?: string;
    adminAccountId?: string;
    storeId?: string;
    storeStatus?: string;
    legacySellerEmail?: string | null;
    membershipRole?: string;
    permissions: string[];
    mfaVerified: boolean;
    reauthVerifiedAt?: Date | null;
}

declare global {
    namespace Express {
        interface Request {
            user?: IJWTPayload;
            portalContext?: IPortalContext;
        }
    }
}

export {};
