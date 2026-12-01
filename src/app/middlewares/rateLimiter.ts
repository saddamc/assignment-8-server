import { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";

type RateLimitOptions = {
    windowMs: number;
    maxRequests: number;
    bucketName: string;
};

type RequestBucket = { count: number; expiresAt: number };

const getClientKey = (req: Request) => req.ip || req.socket.remoteAddress || "unknown";

/**
 * In-memory protection for local/single-instance deployments. The public API
 * limit is intentionally broad; credential and OTP endpoints use the stricter
 * limiter below. A distributed deployment must replace these Maps with Redis
 * or another shared store before horizontal scaling.
 */
export const createRateLimiter = ({ windowMs, maxRequests, bucketName }: RateLimitOptions) => {
    const requestBuckets = new Map<string, RequestBucket>();

    return (req: Request, res: Response, next: NextFunction) => {
        const key = `${bucketName}:${getClientKey(req)}`;
        const now = Date.now();
        const bucket = requestBuckets.get(key);

        if (!bucket || bucket.expiresAt <= now) {
            requestBuckets.set(key, { count: 1, expiresAt: now + windowMs });
            return next();
        }

        if (bucket.count >= maxRequests) {
            const retryAfterSeconds = Math.max(1, Math.ceil((bucket.expiresAt - now) / 1000));
            res.setHeader("Retry-After", retryAfterSeconds.toString());
            return res.status(httpStatus.TOO_MANY_REQUESTS).json({
                success: false,
                message: "Too many requests. Please try again later.",
                retryAfterSeconds,
            });
        }

        bucket.count += 1;
        requestBuckets.set(key, bucket);
        return next();
    };
};

// Browsing, profiles and normal dashboard reads must not be throttled by the
// same low limit used to defend password/OTP endpoints.
const rateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 1_200,
    bucketName: "api",
});

export const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 20,
    bucketName: "auth",
});

export default rateLimiter;
