import { createRemoteJWKSet, jwtVerify } from "jose";
import { col, oid } from "./db.js";

let jwks;
const getJwks = () =>
  (jwks ??= createRemoteJWKSet(new URL(`${process.env.CLIENT_URL}/api/auth/jwks`)));

// Flow: Bearer token -> signature/expiry check against Better Auth JWKS -> load user from DB
// (role and isBlocked always come from the database, never from the token or the client).
export async function verifyJWT(req, res, next) {
  try {
    const token = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7)
      : null;
    if (!token) return res.status(401).json({ message: "Missing token" });

    const { payload } = await jwtVerify(token, getJwks());
    const id = payload.id || payload.sub;
    const user = await col("user").findOne({ $or: [{ _id: oid(id) }, { id }] });
    if (!user) return res.status(401).json({ message: "User not found" });
    if (user.isBlocked) return res.status(403).json({ message: "Your account is blocked" });

    req.user = { ...user, _id: user._id, role: user.role || "customer" };
    next();
  } catch {
    res.status(401).json({ message: "Invalid or expired token" });
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role)
    ? next()
    : res.status(403).json({ message: "Forbidden for your role" });

export const isPremium = (u) =>
  u.subscriptionPlan === "premium" &&
  (!u.subscriptionExpiresAt || new Date(u.subscriptionExpiresAt) > new Date());

export function errorHandler(err, req, res, next) {
  console.error(err);
  res.status(err.status || 500).json({ message: err.message || "Server error" });
}
