import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { notifyRole } from "../services/notifications.js";
import { ApiError, ok } from "../utils/api.js";

const DAMAGE_REASONS = new Set([
  "Cracked / Leaking Gallon",
  "Damaged Cap / Broken Seal",
  "Contaminated / Unsanitary Container",
  "Damaged During Transit",
  "Other"
]);
const REPORTER_ROLES = {
  customer: "Customer",
  user: "Customer",
  washer: "Washer",
  rider: "Rider",
  admin: "Admin"
};
const REPORT_STATUSES = new Set(["Resolved", "Written Off"]);

function mapDatabaseReport(row) {
  return {
    id: Number(row.id),
    orderId: Number(row.order_id),
    orderCode: row.order_code,
    customerId: row.customer_id === null ? null : Number(row.customer_id),
    customerName: row.customer_name,
    containerType: row.container_type,
    quantity: Number(row.quantity),
    reason: row.reason,
    notes: row.notes || "",
    reportedBy: row.reported_by,
    reporterUserId: row.reported_by_user_id === null ? null : Number(row.reported_by_user_id),
    reporterRole: row.reporter_role,
    reportedAt: row.reported_at instanceof Date ? row.reported_at.toISOString() : row.reported_at,
    status: row.status,
    inventoryDeducted: Boolean(row.inventory_deducted)
  };
}

function validateInput(body, maxQuantity) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  const quantity = Number(payload.quantity);
  if (payload.notes !== undefined && payload.notes !== null && typeof payload.notes !== "string") {
    throw new ApiError(422, "Additional notes must be text.");
  }
  const notes = typeof payload.notes === "string" ? payload.notes.trim() : "";

  if (!DAMAGE_REASONS.has(reason)) throw new ApiError(422, "Select a valid damage reason.");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity) {
    throw new ApiError(422, `Affected quantity must be a whole number from 1 to ${maxQuantity}.`);
  }
  if (notes.length > 1000) throw new ApiError(422, "Additional notes must be 1000 characters or fewer.");
  return { reason, quantity, notes };
}

function assertCanReport(req, order) {
  if (["customer", "user"].includes(String(req.user.role || "").toLowerCase()) &&
      Number(order.customer_id) !== Number(req.user.id)) {
    throw new ApiError(404, "Order not found.");
  }
  if (req.user.role === "rider" && Number(order.rider_id) !== Number(req.user.id)) {
    throw new ApiError(404, "Assigned delivery order not found.");
  }
}

function toOrderDamageReport(report) {
  return {
    id: report.id,
    orderId: report.orderId,
    orderCode: report.orderCode,
    customerId: report.customerId,
    customerName: report.customerName,
    reportedBy: report.reportedBy,
    reporterUserId: report.reporterUserId,
    reporterRole: report.reporterRole,
    containerType: report.containerType,
    quantity: report.quantity,
    reason: report.reason,
    notes: report.notes,
    reportedAt: report.reportedAt,
    status: report.status,
    inventoryDeducted: report.inventoryDeducted
  };
}

export async function reportDamage(req, res) {
  const orderId = Number(req.params.id);
  if (!Number.isSafeInteger(orderId) || orderId < 1) throw new ApiError(404, "Order not found.");
  const reporterRole = REPORTER_ROLES[String(req.user.role || "").toLowerCase()];
  if (!reporterRole) throw new ApiError(403, "You do not have permission to report damage.");

  const report = usesJsonStore()
    ? await updateJsonStore(data => {
      if (!Array.isArray(data.damageReports)) data.damageReports = [];
      const order = data.orders.find(item => Number(item.id) === orderId);
      if (!order) throw new ApiError(404, "Order not found.");
      assertCanReport(req, order);
      const product = data.products.find(item => Number(item.id) === Number(order.product_id));
      if (!product) throw new ApiError(404, "Order product not found.");
      const input = validateInput(req.body, Number(order.quantity));
      const record = {
        id: data.counters.damage_report++,
        orderId: Number(order.id),
        orderCode: order.order_code || String(order.id),
        customerId: order.customer_id === undefined || order.customer_id === null ? null : Number(order.customer_id),
        customerName: order.customer_name || "Walk-in customer",
        containerType: product.container_type || product.name,
        ...input,
        reportedBy: req.user.full_name || req.user.name || "Station staff",
        reporterUserId: Number(req.user.id),
        reporterRole,
        reportedAt: new Date().toISOString(),
        status: "Reported",
        inventoryDeducted: false
      };
      order.damageReport = toOrderDamageReport(record);
      data.damageReports.push(record);
      return record;
    })
    : await withTransaction(async client => {
      const { rows } = await client.query(
        `SELECT o.*, p.name AS product_name, p.container_type
         FROM orders o JOIN products p ON p.id = o.product_id
         WHERE o.id = $1 FOR UPDATE OF o`,
        [orderId]
      );
      const order = rows[0];
      if (!order) throw new ApiError(404, "Order not found.");
      assertCanReport(req, order);
      const input = validateInput(req.body, Number(order.quantity));
      const reportedBy = req.user.full_name || req.user.name || "Station staff";
      const inserted = await client.query(
        `INSERT INTO damage_reports
          (order_id, customer_id, customer_name, order_code, container_type, quantity, reason, notes,
           reported_by_user_id, reported_by, reporter_role)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [order.id, order.customer_id, order.customer_name, order.order_code, order.container_type || order.product_name,
          input.quantity, input.reason, input.notes, req.user.id, reportedBy, reporterRole]
      );
      const record = mapDatabaseReport(inserted.rows[0]);
      await client.query("UPDATE orders SET damage_report = $1::jsonb WHERE id = $2", [JSON.stringify(toOrderDamageReport(record)), order.id]);
      return record;
    });

  await notifyRole("admin", {
    title: "Damaged Gallon Reported",
    message: `Damaged Gallon Reported on Order #${report.orderCode} by ${report.reporterRole} for Customer ${report.customerName}`,
    type: "damage_report",
    orderId: report.orderId
  });
  return ok(res, report, "Damaged gallon report submitted.", 201);
}

export async function adminDamageReports(_req, res) {
  const reports = usesJsonStore()
    ? await readJsonStore(data => (data.damageReports || [])
      .slice()
      .sort((left, right) => String(right.reportedAt).localeCompare(String(left.reportedAt))))
    : (await pool.query("SELECT * FROM damage_reports ORDER BY reported_at DESC, id DESC")).rows.map(mapDatabaseReport);
  return ok(res, reports, "Damaged gallon reports loaded.");
}

function deductJsonInventory(data, report) {
  const code = String(report.containerType || "").trim().toLowerCase();
  const item = (data.inventory || []).find(entry =>
    String(entry.item_code || "").trim().toLowerCase() === code ||
    String(entry.item_name || "").trim().toLowerCase() === code
  );
  if (!item) throw new ApiError(422, `No station inventory item matches ${report.containerType}.`);
  if (Number(item.quantity) < Number(report.quantity)) {
    throw new ApiError(409, `Not enough ${item.item_name || report.containerType} in station inventory to write off.`);
  }
  item.quantity = Number(item.quantity) - Number(report.quantity);
  item.updated_at = new Date().toISOString();
}

export async function updateDamageReportStatus(req, res) {
  const reportId = Number(req.params.id);
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const deductStock = body.deductStock === true;
  if (!Number.isSafeInteger(reportId) || reportId < 1) throw new ApiError(404, "Damage report not found.");
  if (!REPORT_STATUSES.has(status)) throw new ApiError(422, "Status must be Resolved or Written Off.");
  if (deductStock && status !== "Written Off") throw new ApiError(422, "Inventory can only be deducted when a report is written off.");

  const updated = usesJsonStore()
    ? await updateJsonStore(data => {
      if (!Array.isArray(data.damageReports)) data.damageReports = [];
      const report = data.damageReports.find(item => Number(item.id) === reportId);
      if (!report) return null;
      if (deductStock && !report.inventoryDeducted) deductJsonInventory(data, report);
      report.status = status;
      if (deductStock) report.inventoryDeducted = true;
      const order = data.orders.find(item => Number(item.id) === Number(report.orderId));
      if (order && Number(order.damageReport?.id) === reportId) order.damageReport = toOrderDamageReport(report);
      return report;
    })
    : await withTransaction(async client => {
      const { rows } = await client.query("SELECT * FROM damage_reports WHERE id = $1 FOR UPDATE", [reportId]);
      const current = rows[0];
      if (!current) return null;
      if (deductStock && !current.inventory_deducted) {
        const inventory = await client.query(
          "SELECT * FROM inventory WHERE LOWER(item_code) = LOWER($1) OR LOWER(item_name) = LOWER($1) FOR UPDATE",
          [current.container_type]
        );
        const item = inventory.rows[0];
        if (!item) throw new ApiError(422, `No station inventory item matches ${current.container_type}.`);
        if (Number(item.quantity) < Number(current.quantity)) {
          throw new ApiError(409, `Not enough ${item.item_name} in station inventory to write off.`);
        }
        await client.query("UPDATE inventory SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2", [current.quantity, item.id]);
      }
      const result = await client.query(
        `UPDATE damage_reports SET status = $1, inventory_deducted = inventory_deducted OR $2
         WHERE id = $3 RETURNING *`,
        [status, deductStock, reportId]
      );
      const report = mapDatabaseReport(result.rows[0]);
      await client.query(
        `UPDATE orders SET damage_report = $1::jsonb
         WHERE id = $2 AND damage_report->>'id' = $3`,
        [JSON.stringify(toOrderDamageReport(report)), report.orderId, String(report.id)]
      );
      return report;
    });

  if (!updated) throw new ApiError(404, "Damage report not found.");
  return ok(res, updated, "Damage report status updated.");
}
