import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { pool, usesJsonStore } from "../db.js";
import { readJsonStore } from "../jsonStore.js";
import { ApiError, asyncHandler } from "../utils/api.js";

export const authenticate = asyncHandler(async (req, _res, next) => {
  const bearer = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const token = bearer || req.cookies?.mwrs_session;
  if (!token) throw new ApiError(401, "Authentication is required.");

  let claims;
  try {
    claims = jwt.verify(token, config.jwtSecret, { issuer: "mwrs-api" });
  } catch {
    throw new ApiError(401, "Your session is invalid or has expired.");
  }

  const user = usesJsonStore()
    ? await readJsonStore(data => data.users.find(account => String(account.id) === String(claims.sub)) || null)
    : (await pool.query(
      "SELECT id, full_name, email, phone, role, address, photo_url, is_active FROM users WHERE id = $1",
      [claims.sub]
    )).rows[0];
  if (!user || !user.is_active) throw new ApiError(401, "This account is unavailable.");
  req.user = user;
  next();
});

export const allowRoles = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.role)) return next(new ApiError(403, "You do not have permission to access this resource."));
  next();
};