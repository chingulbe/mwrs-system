import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import * as auth from "../controllers/authController.js";
import * as orders from "../controllers/orderController.js";
import * as washer from "../controllers/washerController.js";
import * as domain from "../controllers/domainController.js";
import * as ratings from "../controllers/ratingController.js";
import * as notifications from "../controllers/notificationController.js";
import * as containerReturns from "../controllers/containerReturnController.js";
import * as damageReports from "../controllers/damageReportController.js";
import * as station from "../controllers/stationController.js";
import { authenticate, allowRoles } from "../middleware/auth.js";
import { profilePhotoUpload } from "../middleware/upload.js";
import { getStorageMode } from "../db.js";
import { asyncHandler } from "../utils/api.js";

const router = Router();
const limitResponse = (_req, res) => res.status(429).json({
	success: false, message: "Too many attempts. Please try again later.", data: null, errors: null
});
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, handler: limitResponse });
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, handler: limitResponse });
const endpoint = handler => asyncHandler(handler);
const admin = [authenticate, allowRoles("admin")];
const customerDirectoryStaff = [authenticate, allowRoles("admin", "washer")];
const customer = [authenticate, allowRoles("customer", "user")];
const washerOnly = [authenticate, allowRoles("washer")];
const rider = [authenticate, allowRoles("rider")];
const internalStaff = [authenticate, allowRoles("admin", "rider", "washer")];
const damageReporters = [authenticate, allowRoles("customer", "user", "washer", "rider", "admin")];
const borrowedContainerStaff = [authenticate, allowRoles("admin", "rider")];

router.get("/health", (_req, res) => res.json({ success: true, message: "API is healthy.", data: { status: "ok", storage: getStorageMode() }, errors: null }));
router.get("/ratings/summary", endpoint(ratings.publicRatingSummary));
router.get("/station/status", endpoint(station.stationStatus));
router.put("/admin/station/status", ...admin, endpoint(station.updateStationStatus));

router.post("/auth/register", authLimiter, endpoint(auth.register));
router.post("/auth/register/resend-code", resetLimiter, endpoint(auth.resendRegistrationCode));
router.post("/auth/resend-otp", resetLimiter, endpoint(auth.resendRegistrationCode));
router.post("/auth/register/verify-code", authLimiter, endpoint(auth.verifyRegistrationCode));
router.post("/auth/login", authLimiter, endpoint(auth.login));
router.post("/auth/logout", endpoint(auth.logout));
router.post("/auth/forgot-password/send-code", resetLimiter, endpoint(auth.sendResetCode));
router.post("/auth/forgot-password/verify-code", resetLimiter, endpoint(auth.verifyResetCode));
router.post("/auth/forgot-password/reset", resetLimiter, endpoint(auth.resetPassword));
router.get("/profile", authenticate, endpoint(auth.getProfile));
router.put("/profile", authenticate, endpoint(auth.updateProfile));
router.post("/profile/photo", authenticate, (req, res, next) => profilePhotoUpload(req, res, error => error ? next(error) : next()), endpoint(auth.updateProfilePhoto));
router.get("/auth/me", authenticate, endpoint(auth.getProfile));
router.get("/users/profile", authenticate, endpoint(auth.getProfile));
router.put("/users/profile", authenticate, endpoint(auth.updateProfile));
router.post("/users/profile/photo", authenticate, (req, res, next) => profilePhotoUpload(req, res, error => error ? next(error) : next()), endpoint(auth.updateProfilePhoto));
router.get("/customers", ...customerDirectoryStaff, endpoint(domain.customerDirectory));
router.get("/notifications", authenticate, endpoint(notifications.listNotifications));
router.patch("/notifications/:id/read", authenticate, endpoint(notifications.markRead));
router.patch("/notifications/read-all", authenticate, endpoint(notifications.markAllRead));
router.get("/customer/container-balance", ...customer, endpoint(containerReturns.customerContainerBalance));
router.get("/customer/container-history", ...customer, endpoint(containerReturns.customerContainerHistory));
router.post("/customer/container-return-requests", ...customer, endpoint(containerReturns.createContainerReturnRequest));
router.get("/staff/container-return-requests", ...internalStaff, endpoint(containerReturns.staffContainerReturnRequests));
router.patch("/staff/container-return-requests/:id/returned", ...internalStaff, endpoint(containerReturns.markContainerReturnReceived));
router.get("/staff/borrowed-containers", ...borrowedContainerStaff, endpoint(domain.listBorrowed));
router.patch("/staff/borrowed-containers/:id/return", ...borrowedContainerStaff, endpoint(domain.returnBorrowed));

router.get("/staff/attendance/today", ...internalStaff, endpoint(domain.todayAttendance));
router.post("/staff/attendance/clock-in", ...internalStaff, endpoint(domain.clockIn));
router.post("/staff/attendance/clock-out", ...internalStaff, endpoint(domain.clockOut));

router.post("/orders", ...customer, endpoint(orders.placeOrder));
router.post("/orders/:id/report-damage", ...damageReporters, endpoint(damageReports.reportDamage));
router.get("/customer/orders", ...customer, endpoint(orders.customerOrders));
router.post("/customer/orders", ...customer, endpoint(orders.placeOrder));
router.post("/customer/orders/:id/rate", ...customer, endpoint(ratings.submitRating));
router.get("/customer/addresses", ...customer, endpoint(orders.customerAddresses));
router.post("/customer/addresses", ...customer, endpoint(orders.addAddress));
router.put("/customer/addresses/:id", ...customer, endpoint(orders.updateAddress));

router.get("/washer/queue", ...washerOnly, endpoint(washer.queue));
router.get("/washer/tank", ...washerOnly, endpoint(washer.tankStatus));
router.post("/washer/queue/:id/complete", ...washerOnly, endpoint(washer.completeRefill));
router.post("/washer/tank/refill", ...washerOnly, endpoint(washer.refillTank));
router.post("/washer/walkin-order", ...washerOnly, endpoint(washer.walkInOrder));

router.get("/rider/deliveries", ...rider, endpoint(domain.riderDeliveries));
router.get("/rider/summary", ...rider, endpoint(domain.riderSummary));
router.patch("/rider/deliveries/:id/status", ...rider, endpoint(domain.riderUpdateStatus));

router.get("/admin/overview", ...admin, endpoint(domain.adminOverview));
router.put("/admin/tank/threshold", ...admin, endpoint(domain.updateTankThreshold));
router.get("/admin/orders", ...admin, endpoint(domain.adminOrders));
router.get("/admin/damage-reports", ...admin, endpoint(damageReports.adminDamageReports));
router.patch("/admin/damage-reports/:id/status", ...admin, endpoint(damageReports.updateDamageReportStatus));
router.get("/admin/ratings", ...admin, endpoint(ratings.adminRatings));
router.post("/admin/pos/sale", ...admin, endpoint(domain.posSale));
router.patch("/admin/orders/:id/assign-rider", ...admin, endpoint(domain.assignRider));
router.patch("/admin/orders/:id/status", ...admin, endpoint(domain.adminUpdateOrderStatus));
router.get("/admin/inventory", ...admin, endpoint(domain.listInventory));
router.put("/admin/inventory/:id", ...admin, endpoint(domain.updateInventory));
router.get("/admin/borrowed-containers", ...admin, endpoint(domain.listBorrowed));
router.patch("/admin/borrowed-containers/:id/return", ...admin, endpoint(domain.returnBorrowed));
router.post("/admin/borrowed-containers", ...admin, endpoint(domain.createBorrowedContainer));
router.get("/admin/lab-tests", ...admin, endpoint(domain.listLabTests));
router.get("/admin/expenses", ...admin, endpoint(domain.listExpenses));
router.post("/admin/expenses", ...admin, endpoint(domain.createExpense));
router.get("/admin/payroll", ...admin, endpoint(domain.payroll));
router.put("/admin/payroll/config", ...admin, endpoint(domain.updatePayrollConfig));
router.get("/payroll", ...admin, endpoint(domain.payroll));
router.put("/payroll/config", ...admin, endpoint(domain.updatePayrollConfig));
router.get("/admin/users", ...admin, endpoint(domain.listUsers));
router.post("/admin/users", ...admin, endpoint(domain.createStaff));
router.patch("/admin/users/:id/toggle-status", ...admin, endpoint(domain.toggleUserStatus));
router.post("/admin/lab-tests", ...admin, endpoint(domain.createLabTest));

export default router;