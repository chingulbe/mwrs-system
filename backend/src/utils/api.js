import { randomBytes } from "node:crypto";

export class ApiError extends Error {
  constructor(status, message, errors = null) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export const ok = (res, data, message = "OK", status = 200) =>
  res.status(status).json({ success: true, message, data, errors: null });

export const asyncHandler = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function requireFields(body, fields) {
  const missing = fields.filter(field => body[field] === undefined || body[field] === null || String(body[field]).trim() === "");
  if (missing.length) throw new ApiError(422, "Please complete all required fields.", missing.map(field => ({ field, message: "Required" })));
}

export function validateCustomerName(value) {
  const name = String(value ?? "").trim();
  if (name.length < 2 || !/^[A-Za-zÀ-ÿÑñ\s.'-]+$/.test(name)) {
    throw new ApiError(422, "Customer name must contain letters only and no special characters.");
  }
  return name;
}

export function validateCustomerPhone(value, { required = false } = {}) {
  const phone = String(value ?? "").trim();
  if ((required && !phone) || (phone && !/^09\d{9}$/.test(phone))) {
    throw new ApiError(422, "Mobile number must be exactly 11 digits (e.g., 09XXXXXXXXX).");
  }
  return phone;
}

export function positiveNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new ApiError(422, `${field} must be a positive number.`);
  return number;
}

export const createOrderCode = prefix => `${prefix}-${randomBytes(4).toString("hex").toUpperCase()}`;