import jwt, { JwtPayload, Secret, SignOptions } from "jsonwebtoken";

export type PortalAudience = "cabro-customer" | "cabro-seller" | "cabro-admin";

const JWT_ISSUER = "cabro-auth";

const generateToken = (
    payload: Record<string, unknown>,
    secret: Secret,
    expiresIn: string,
    audience?: PortalAudience
) => {
    const options: SignOptions = {
        algorithm: "HS256",
        expiresIn: expiresIn as SignOptions["expiresIn"],
        ...(audience ? { audience, issuer: JWT_ISSUER } : {}),
    };

    return jwt.sign(payload, secret, options);
};

const verifyToken = (token: string, secret: Secret, audience?: PortalAudience) => {
    if (audience) {
        return jwt.verify(token, secret, {
            audience,
            issuer: JWT_ISSUER,
        }) as JwtPayload;
    }

    return jwt.verify(token, secret) as JwtPayload;
};

export const jwtHelper = {
    generateToken,
    verifyToken,
};
