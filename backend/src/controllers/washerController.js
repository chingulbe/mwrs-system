import { pool, usesJsonStore, withTransaction } from "../db.js";
import { leastLoadedActiveRider } from "../services/orderAssignment.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { notifyRole, notifyUsers } from "../services/notifications.js";
import {
  buildBorrowedContainerDeductionPlan,
  buildOrderInventoryDeductionPlan,
  deductDatabaseInventory,
  deductJsonInventory
} from "../services/inventory.js";
import { ApiError, createOrderCode, ok, positiveNumber, requireFields, validateCustomerName, validateCustomerPhone } from "../utils/api.js";

function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.startsWith("63") ? `0${digits.slice(2)}` : digits;
}

const normalizedPhoneSql = column =>
  `regexp_replace(regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g'), '^63', '0')`;

function containerModeFrom(body) {
  const value = String(body.containerMode ?? body.container_mode ?? body.container_option ?? "").trim().toLowerCase();
  if (value === "borrow" || value === "borrow container") return "borrow";
  if (value === "own" || value === "own container" || value === "own gallon") return "own";
  return null;
}

export async function queue(_req, res) {
  if (usesJsonStore()) {
    const orders = await readJsonStore(data => data.orders
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      )
      .map(order => {
        const product = data.products.find(item => item.id === order.product_id);
        return { ...order, product_name: product?.name, container_type: product?.container_type, volume_in_gallons: product?.volume_in_gallons };
      }));
    return ok(res, orders, "Refill queue loaded.");
  }
  const { rows } = await pool.query(
    `SELECT o.*, o.damage_report AS "damageReport", p.name AS product_name, p.container_type, p.volume_in_gallons
     FROM orders o JOIN products p ON p.id = o.product_id
     ORDER BY o.created_at DESC`
  );
  return ok(res, rows, "Refill queue loaded.");
}

export async function tankStatus(_req, res) {
  if (usesJsonStore()) return ok(res, await readJsonStore(data => data.tank_status), "Tank status loaded.");
  const { rows } = await pool.query("SELECT * FROM tank_status WHERE id = 1");
  if (!rows[0]) throw new ApiError(404, "Tank status has not been initialized.");
  return ok(res, rows[0], "Tank status loaded.");
}

export async function completeRefill(req, res) {
  let result;
  if (usesJsonStore()) {
    result = await updateJsonStore(data => {
      const current = data.orders.find(item => item.id === Number(req.params.id));
      if (!current) throw new ApiError(404, "Active refill order not found.");
      if (current.inventoryDeducted === true || current.inventory_deducted === true) {
        throw new ApiError(409, "Inventory has already been deducted for this order.");
      }
      if (!["Pending", "Preparing"].includes(current.status)) throw new ApiError(404, "Active refill order not found.");
      const product = data.products.find(item => item.id === current.product_id);
      if (!product) throw new ApiError(404, "Order product not found.");
      const quantity = Number(current.quantity);
      const gallons = Number(product.volume_in_gallons) * quantity;
      const deductionPlan = buildOrderInventoryDeductionPlan(data.inventory, current, product.container_type);
      const lowStockItem = deductionPlan.items.find(item =>
        Number(item.quantity) > Number(item.min_stock) &&
        Math.max(0, Number(item.quantity) - quantity) <= Number(item.min_stock)
      )?.item_name || null;
      const tank = data.tank_status;
      if (Number(tank.current_level) < gallons) throw new ApiError(409, "Insufficient water in the active tank.");
      const previousLevel = Number(tank.current_level);
      deductJsonInventory(deductionPlan);
      tank.current_level = Number(tank.current_level) - gallons;
      tank.total_produced_today = Number(tank.total_produced_today) + gallons;
      tank.updated_by_washer_id = Number(req.user.id);
      tank.updated_at = new Date().toISOString();
      data.tank_logs.push({ id: data.counters.tank_log++, event_type: "production", gallons, order_id: current.id, performed_by_user_id: Number(req.user.id), created_at: tank.updated_at });
      current.status = "Ready";
      current.inventoryDeducted = true;
      if (deductionPlan.containerItem) current.container_stock_deducted = true;
      const threshold = Number(tank.tank_capacity) * Number(tank.low_level_threshold_pct || 15) / 100;
      return {
        order: { ...current, order_code: current.order_code, gallons_deducted: gallons, product_name: product.name },
        inventory: data.inventory,
        lowStockItem,
        crossedLowThreshold: previousLevel > threshold && Number(tank.current_level) <= threshold
      };
    });
  } else result = await withTransaction(async client => {
    const { rows } = await client.query(
    `SELECT o.*, p.volume_in_gallons, p.container_type FROM orders o JOIN products p ON p.id = o.product_id
       WHERE o.id = $1 FOR UPDATE OF o`, [req.params.id]
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, "Active refill order not found.");
    if (row.inventory_deducted === true) throw new ApiError(409, "Inventory has already been deducted for this order.");
    if (!["Pending", "Preparing"].includes(row.status)) throw new ApiError(404, "Active refill order not found.");
    const requiredGallons = Number(row.volume_in_gallons) * row.quantity;
    const { rows: inventory } = await client.query("SELECT * FROM inventory FOR UPDATE");
    const deductionPlan = buildOrderInventoryDeductionPlan(inventory, row, row.container_type);
    const lowStockItem = deductionPlan.items.find(item =>
      Number(item.quantity) > Number(item.min_stock) &&
      Math.max(0, Number(item.quantity) - Number(row.quantity)) <= Number(item.min_stock)
    )?.item_name || null;
    const tank = await client.query("SELECT * FROM tank_status WHERE id = 1 FOR UPDATE");
    if (!tank.rows[0] || Number(tank.rows[0].current_level) < requiredGallons) throw new ApiError(409, "Insufficient water in the active tank.");
    const previousLevel = Number(tank.rows[0].current_level);
    const threshold = Number(tank.rows[0].tank_capacity) * Number(tank.rows[0].low_level_threshold_pct || 15) / 100;
    await client.query(
      `UPDATE tank_status SET current_level = current_level - $1,
       total_produced_today = total_produced_today + $1, updated_by_washer_id = $2, updated_at = NOW() WHERE id = 1`,
      [requiredGallons, req.user.id]
    );
    const updatedInventory = await deductDatabaseInventory(client, deductionPlan);
    await client.query(
      `INSERT INTO tank_logs (event_type, gallons, order_id, performed_by_user_id, notes)
       VALUES ('production', $1, $2, $3, 'Washer completed refill')`,
      [requiredGallons, row.id, req.user.id]
    );
    const updated = await client.query(
      "UPDATE orders SET status = 'Ready', inventory_deducted = TRUE, container_stock_deducted = container_stock_deducted OR $2 WHERE id = $1 RETURNING *",
      [row.id, Boolean(deductionPlan.containerItem)]
    );
    const { rows: products } = await client.query("SELECT name FROM products WHERE id = $1", [row.product_id]);
    return {
      order: { ...updated.rows[0], inventoryDeducted: true, gallons_deducted: requiredGallons, product_name: products[0]?.name },
      inventory: updatedInventory,
      lowStockItem,
      crossedLowThreshold: previousLevel > threshold && previousLevel - requiredGallons <= threshold
    };
  });
  const order = result.order;
  const statusMessage = `Order ${order.order_code || order.id} is ready for pickup or delivery.`;
  await Promise.all([
    order.customer_id ? notifyUsers([order.customer_id], { title: "Your order is ready", message: statusMessage, type: "order_status", orderId: order.id }) : Promise.resolve(),
    order.rider_id ? notifyUsers([order.rider_id], { title: "Delivery ready", message: `${statusMessage} Destination: ${order.delivery_address || "Store pickup"}.`, type: "delivery_ready", orderId: order.id }) : Promise.resolve(),
    result.lowStockItem ? notifyRole("admin", { title: "Low inventory", message: `${result.lowStockItem} is below its minimum stock level.`, type: "low_stock" }) : Promise.resolve(),
    result.crossedLowThreshold ? notifyRole("admin", { title: "Low water tank", message: "Tank level has dropped below its configured threshold.", type: "low_tank", orderId: order.id }) : Promise.resolve()
  ]);
  return ok(res, { ...order, inventory: result.inventory }, "Refill marked ready and tank updated.");
}

export async function refillTank(req, res) {
  const capacity = req.body.tank_capacity === undefined ? 60 : positiveNumber(req.body.tank_capacity, "tank_capacity");
  if (usesJsonStore()) {
    const tank = await updateJsonStore(data => {
      data.tank_status.tank_capacity = capacity;
      data.tank_status.current_level = capacity;
      data.tank_status.total_produced_today = 0;
      data.tank_status.last_refilled_at = new Date().toISOString();
      data.tank_status.updated_by_washer_id = Number(req.user.id);
      data.tank_status.updated_at = data.tank_status.last_refilled_at;
      data.tank_logs.push({ id: data.counters.tank_log++, event_type: "refill", gallons: capacity, performed_by_user_id: Number(req.user.id), created_at: data.tank_status.last_refilled_at });
      return data.tank_status;
    });
    return ok(res, tank, "Tank refilled.");
  }

  const tank = await withTransaction(async client => {
    const { rows } = await client.query(
      `UPDATE tank_status SET current_level = tank_capacity, total_produced_today = 0,
       last_refilled_at = NOW(), updated_by_washer_id = $1, updated_at = NOW()
       WHERE id = 1 RETURNING *`, [req.user.id]
    );
    if (!rows[0]) throw new ApiError(500, "Tank status has not been initialized.");
    await client.query(
      `INSERT INTO tank_logs (event_type, gallons, performed_by_user_id, notes)
       VALUES ('refill', $1, $2, 'Tank reset to full capacity')`, [rows[0].tank_capacity, req.user.id]
    );
    return rows[0];
  });
  return ok(res, tank, "Tank refilled.");
}

export async function walkInOrder(req, res) {
  const customerName = validateCustomerName(req.body.customer_name);
  const customerPhone = validateCustomerPhone(req.body.customer_phone);
  requireFields(req.body, ["product_id", "quantity"]);
  const quantity = positiveNumber(req.body.quantity, "quantity");
  if (!Number.isInteger(quantity)) throw new ApiError(422, "quantity must be a whole number.");
  const containerMode = containerModeFrom(req.body);
  if (!containerMode) throw new ApiError(422, "Choose Own Container or Borrow Container.");
  const containerOption = containerMode === "borrow" ? "Borrow" : "Own Gallon";
  const fulfillment = req.body.fulfillment_type || "Store pickup";
  if (!["Store pickup", "Home delivery"].includes(fulfillment)) throw new ApiError(422, "Invalid fulfillment type.");
  if (fulfillment === "Home delivery" && !req.body.delivery_address) throw new ApiError(422, "A delivery address is required.");
  if (usesJsonStore()) {
    const order = await updateJsonStore(data => {
      const product = data.products.find(item => item.id === Number(req.body.product_id) && item.is_active);
      if (!product) throw new ApiError(404, "Product not found.");
      const customer = data.users.find(user =>
        user.role === "customer" && normalizePhone(user.phone) === normalizePhone(customerPhone)
      );
      if (containerMode === "borrow") {
        const deductionPlan = buildBorrowedContainerDeductionPlan(data.inventory, quantity, product.container_type);
        deductJsonInventory(deductionPlan);
      }
      const riders = data.users.filter(user => user.role === "rider" && user.is_active)
        .map(user => ({ user, load: data.orders.filter(item => item.rider_id === user.id && item.status !== "Delivered").length }))
        .sort((left, right) => left.load - right.load || left.user.id - right.user.id);
      const isDelivery = fulfillment === "Home delivery";
      const unitPrice = isDelivery ? Number(product.delivery_price) : Number(product.pickup_price);
      const refillSubtotal = quantity * unitPrice;
      const totalAmount = refillSubtotal;
      const createdAt = new Date().toISOString();
      const order = {
        id: data.counters.order++, order_code: createOrderCode("MW"), customer_id: customer?.id ?? null,
        customer_name: customerName, order_type: "Walk-in", container_option: containerOption,
        container_mode: containerMode, container_stock_deducted: containerMode === "borrow",
        product_id: product.id, quantity, customer_phone: customerPhone || null,
        delivery_address: isDelivery ? req.body.delivery_address : null,
        total_amount: totalAmount,
        payment_status: fulfillment === "Store pickup", fulfillment_type: fulfillment,
        rider_id: isDelivery ? riders[0]?.user.id || null : null,
        status: "Pending", rating: null, created_at: createdAt
      };
      data.orders.push(order);
      if (containerMode === "borrow") {
        data.borrowed_containers.push({
          id: data.counters.borrowed++, customer_id: customer?.id ?? null, order_id: order.id,
          customer_name: customerName,
          customer_phone: customerPhone || null, container_size: product.container_type,
          quantity, date_borrowed: createdAt, returned_quantity: 0,
          is_returned: false, date_returned: null, source: "Walk-in"
        });
      }
      return order;
    });
    return ok(res, order, "Walk-in order added to the refill queue.", 201);
  }

  const order = await withTransaction(async client => {
    const { rows: products } = await client.query("SELECT * FROM products WHERE id = $1 AND is_active = TRUE", [req.body.product_id]);
    if (!products[0]) throw new ApiError(404, "Product not found.");
    const product = products[0];
    let updatedInventory = null;
    if (containerMode === "borrow") {
      const { rows: inventory } = await client.query("SELECT * FROM inventory FOR UPDATE");
      const deductionPlan = buildBorrowedContainerDeductionPlan(inventory, quantity, product.container_type);
      updatedInventory = await deductDatabaseInventory(client, deductionPlan);
    }
    const { rows: customers } = await client.query(
      `SELECT id FROM users WHERE role = 'customer' AND ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql("$1")} LIMIT 1`,
      [customerPhone || null]
    );
    const customerId = customers[0]?.id ?? null;
    const code = createOrderCode("MW");
    const isDelivery = fulfillment === "Home delivery";
    const unitPrice = isDelivery ? Number(product.delivery_price) : Number(product.pickup_price);
    const refillSubtotal = quantity * unitPrice;
    const total = refillSubtotal;
    const riderId = isDelivery ? await leastLoadedActiveRider(client) : null;
    const { rows } = await client.query(
      `INSERT INTO orders (order_code, customer_id, customer_name, order_type, container_option, container_mode,
       container_stock_deducted, product_id, quantity, customer_phone, delivery_address, total_amount,
       payment_status, fulfillment_type, rider_id, status)
       VALUES ($1, $2, $3, 'Walk-in', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'Pending') RETURNING *`,
      [code, customerId, customerName, containerOption, containerMode, containerMode === "borrow",
        product.id, quantity, customerPhone || null, isDelivery ? req.body.delivery_address : null,
        total, fulfillment === "Store pickup", fulfillment, riderId]
    );
    if (containerMode === "borrow") {
      await client.query(
        `INSERT INTO borrowed_containers
         (customer_id, order_id, customer_name, customer_phone, container_size, quantity, source)
         VALUES ((SELECT id FROM users WHERE role = 'customer' AND ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql("$1")} LIMIT 1), $2, $3, $1, $4, $5, 'Walk-in')`,
        [customerPhone || null, rows[0].id, customerName, product.container_type, quantity]
      );
    }
    return { ...rows[0], inventory: updatedInventory };
  });
  return ok(res, order, "Walk-in order added to the refill queue.", 201);
}