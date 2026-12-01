import bcrypt from "bcrypt";
import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { buildOrderInventoryDeductionPlan } from "../services/inventory.js";
import { notifyRole, notifyUsers } from "../services/notifications.js";
import { ApiError, createOrderCode, ok, requireFields, validateCustomerName, validateCustomerPhone } from "../utils/api.js";

const ORDER_STATUSES = ["Pending", "Preparing", "Ready", "Out for Delivery", "Delivered"];

function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.startsWith("63") ? `0${digits.slice(2)}` : digits;
}

function stationDateKey(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function shiftDateKey(value, days) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isPaidOrCompleted(order) {
  return order.payment_status === true || order.payment_status === 1 ||
    String(order.payment_status).toLowerCase() === "true" ||
    ["delivered", "completed"].includes(String(order.status || "").toLowerCase());
}

function isCountedSale(order) {
  return ["online", "walk-in"].includes(String(order.order_type || "").toLowerCase()) &&
    isPaidOrCompleted(order);
}

export function salesSummaryForJson(orders, expenses) {
  const today = stationDateKey(new Date());
  const todayWeekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const weekStart = shiftDateKey(today, -((todayWeekday + 6) % 7));
  const sales = orders.filter(isCountedSale);
  const summarize = matching => matching.reduce((total, order) => ({
    revenue: total.revenue + Number(order.total_amount || 0),
    order_count: total.order_count + 1,
    gallon_count: total.gallon_count + Number(order.quantity || 0)
  }), { revenue: 0, order_count: 0, gallon_count: 0 });
  const dateForOrder = order => stationDateKey(order.created_at || order.createdAt);
  const dailyOrders = sales.filter(order => dateForOrder(order) === today);
  const weeklyOrders = sales.filter(order => dateForOrder(order) >= weekStart && dateForOrder(order) <= today);
  const weekDates = Array.from({ length: 7 }, (_, index) => shiftDateKey(weekStart, index));
  const salesChart = weekDates.map(date => ({
    date,
    sales: summarize(sales.filter(order => dateForOrder(order) === date)).revenue,
    expenses: expenses.filter(expense => stationDateKey(expense.date_incurred || expense.date) === date)
      .reduce((sum, expense) => sum + Number(expense.amount || 0), 0)
  }));
  return {
    daily: summarize(dailyOrders),
    weekly: summarize(weeklyOrders),
    salesChart
  };
}

const normalizedPhoneSql = column =>
  `regexp_replace(regexp_replace(COALESCE(${column}, ''), '[^0-9]', '', 'g'), '^63', '0')`;

function isDeliveryOrder(order) {
  return [order.fulfillment_type, order.fulfillment, order.deliveryMethod]
    .filter(Boolean)
    .some(value => String(value).toLowerCase().includes("deliver"));
}

function normalizeRiderOrderStatus(status) {
  const normalized = String(status || "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (normalized === "pending" || normalized === "pending refill") return "Pending";
  if (normalized === "processing" || normalized === "preparing" || normalized === "for refilling") return "Preparing";
  if (normalized === "ready") return "Ready";
  if (normalized === "out for delivery") return "Out for Delivery";
  if (normalized === "delivered") return "Delivered";
  if (normalized === "completed") return "Completed";
  return status;
}

function riderDeliveryFields(order) {
  const isWalkIn = order.order_type === "Walk-in";
  return {
    ...order,
    status: normalizeRiderOrderStatus(order.status),
    fulfillment: isDeliveryOrder(order) ? "delivery" : "pickup",
    source: order.source || (isWalkIn ? "Walk-in POS" : "Online Order"),
    paymentStatus: order.paymentStatus || (isWalkIn && order.payment_status
      ? "Paid in Store"
      : order.payment_status ? "Paid" : "Cash on Delivery")
  };
}

export async function riderDeliveries(req, res) {
  if (usesJsonStore()) {
    const orders = await readJsonStore(data => data.orders
      .filter(isDeliveryOrder)
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      )
      .map(order => {
        const customerAddress = (data.addresses || []).find(a => a.user_id === order.customer_id && a.line_address === order.delivery_address);
        const mapUrl = order.map_url || (order.latitude && order.longitude ? `https://www.google.com/maps?q=${order.latitude},${order.longitude}` : (customerAddress?.map_url || (customerAddress?.latitude && customerAddress?.longitude ? `https://www.google.com/maps?q=${customerAddress.latitude},${customerAddress.longitude}` : null)));
        return {
          ...riderDeliveryFields(order),
          product_name: data.products.find(product => product.id === order.product_id)?.name,
          container_type: data.products.find(product => product.id === order.product_id)?.container_type || null,
          customer_phone: order.customer_phone || data.users.find(user => user.id === order.customer_id)?.phone || null,
          mine: Number(order.rider_id) === Number(req.user.id),
          latitude: order.latitude || customerAddress?.latitude || null,
          longitude: order.longitude || customerAddress?.longitude || null,
          map_url: mapUrl
        };
      }));
    return ok(res, orders, "Assigned deliveries loaded.");
  }
  const { rows } = await pool.query(
    `SELECT o.*, o.damage_report AS "damageReport", p.name AS product_name, p.container_type, COALESCE(NULLIF(c.phone, ''), o.customer_phone) AS customer_phone,
     (o.rider_id = $1) AS mine
     FROM orders o
     JOIN products p ON p.id = o.product_id LEFT JOIN users c ON c.id = o.customer_id
     WHERE LOWER(COALESCE(o.fulfillment_type, '')) LIKE '%deliver%'
     ORDER BY o.created_at DESC`, [req.user.id]
  );
  return ok(res, rows.map(riderDeliveryFields), "Assigned deliveries loaded.");
}

export async function riderUpdateStatus(req, res) {
  const { status } = req.body;
  if (!["Out for Delivery", "Delivered"].includes(status)) throw new ApiError(422, "Riders may set status to Out for Delivery or Delivered.");
  if (usesJsonStore()) {
    const order = await updateJsonStore(data => {
      const current = data.orders.find(item => item.id === Number(req.params.id) && item.rider_id === Number(req.user.id));
      if (!current || !((status === "Out for Delivery" && current.status === "Ready") || (status === "Delivered" && current.status === "Out for Delivery"))) return null;
      current.status = status;
      if (status === "Delivered") {
        current.payment_status = true;
        current.delivered_at = new Date().toISOString();
      }
      return current;
    });
    if (!order) throw new ApiError(409, "Order is not assigned to you or cannot move to that status.");
    if (order.customer_id) await notifyUsers([order.customer_id], {
      title: `Order ${status}`, message: `Your order ${order.order_code} is now ${status.toLowerCase()}.`,
      type: "order_status", orderId: order.id
    });
    return ok(res, order, "Delivery status updated.");
  }
  const { rows } = await pool.query(
    `UPDATE orders SET status = $1, payment_status = CASE WHEN $1 = 'Delivered' THEN TRUE ELSE payment_status END,
     delivered_at = CASE WHEN $1 = 'Delivered' THEN NOW() ELSE delivered_at END WHERE id = $2 AND rider_id = $3
     AND (($1 = 'Out for Delivery' AND status = 'Ready') OR ($1 = 'Delivered' AND status = 'Out for Delivery')) RETURNING *`,
    [status, req.params.id, req.user.id]
  );
  if (!rows[0]) throw new ApiError(409, "Order is not assigned to you or cannot move to that status.");
  const order = rows[0];
  if (order.customer_id) await notifyUsers([order.customer_id], {
    title: `Order ${status}`,
    message: `Your order ${order.order_code} is now ${status.toLowerCase()}.`,
    type: "order_status",
    orderId: order.id
  });
  return ok(res, order, "Delivery status updated.");
}

export async function adminOverview(_req, res) {
  if (usesJsonStore()) {
    const overview = await readJsonStore(data => {
      const currentMonth = stationDateKey(new Date()).slice(0, 7);
      const revenue = data.orders.filter(order =>
        isPaidOrCompleted(order) && stationDateKey(order.created_at || order.createdAt).slice(0, 7) === currentMonth
      ).reduce((sum, order) => sum + Number(order.total_amount || 0), 0);
      const expenses = data.expenses.filter(expense =>
        stationDateKey(expense.date_incurred || expense.date).slice(0, 7) === currentMonth
      ).reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
      const activeOrders = data.orders.filter(order => order.status !== "Delivered").length;
      const salesSummary = salesSummaryForJson(data.orders, data.expenses);
      return {
        revenue, expenses, net_profit: revenue - expenses,
        roi_percent: expenses ? (revenue - expenses) / expenses * 100 : null,
        active_orders: activeOrders, total_orders: data.orders.length,
        sales_summary: { daily: salesSummary.daily, weekly: salesSummary.weekly },
        sales_chart: salesSummary.salesChart, tank: data.tank_status
      };
    });
    return ok(res, overview, "Overview loaded.");
  }
  const completedOrPaid = "(order_type IN ('Online', 'Walk-in') AND (payment_status = TRUE OR status IN ('Delivered', 'Completed')))";
  const [sales, expenses, daily, totals, tank, salesSummary] = await Promise.all([
    pool.query(
      `SELECT COALESCE(SUM(total_amount), 0) AS revenue FROM orders
       WHERE ${completedOrPaid}
       AND (created_at AT TIME ZONE 'Asia/Manila') >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')`
    ),
    pool.query(
      `SELECT COALESCE(SUM(amount), 0) AS expenses FROM expenses
       WHERE date_incurred >= date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date`
    ),
    pool.query(
      `SELECT d.day::date AS date,
         COALESCE(SUM(o.total_amount) FILTER (WHERE ${completedOrPaid}), 0) AS sales,
         COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.date_incurred = d.day::date), 0) AS expenses
       FROM generate_series(
         date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date,
         date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date + INTERVAL '6 days',
         INTERVAL '1 day'
       ) d(day)
       LEFT JOIN orders o ON (o.created_at AT TIME ZONE 'Asia/Manila')::date = d.day::date
       GROUP BY d.day ORDER BY d.day`
    ),
    pool.query("SELECT COUNT(*) FILTER (WHERE status <> 'Delivered') AS active_orders, COUNT(*) AS total_orders FROM orders"),
    pool.query("SELECT * FROM tank_status WHERE id = 1"),
    pool.query(
      `SELECT
         COALESCE(SUM(total_amount) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date), 0) AS daily_revenue,
         COUNT(*) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date) AS daily_order_count,
         COALESCE(SUM(quantity) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date), 0) AS daily_gallon_count,
         COALESCE(SUM(total_amount) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date >= date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND (created_at AT TIME ZONE 'Asia/Manila')::date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date), 0) AS weekly_revenue,
         COUNT(*) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date >= date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND (created_at AT TIME ZONE 'Asia/Manila')::date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date) AS weekly_order_count,
         COALESCE(SUM(quantity) FILTER (WHERE ${completedOrPaid}
           AND (created_at AT TIME ZONE 'Asia/Manila')::date >= date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
           AND (created_at AT TIME ZONE 'Asia/Manila')::date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date), 0) AS weekly_gallon_count
       FROM orders`
    )
  ]);
  const revenue = Number(sales.rows[0].revenue);
  const costs = Number(expenses.rows[0].expenses);
  return ok(res, {
    revenue, expenses: costs, net_profit: revenue - costs,
    roi_percent: costs ? ((revenue - costs) / costs) * 100 : null,
    sales_chart: daily.rows,
    sales_summary: {
      daily: {
        revenue: Number(salesSummary.rows[0].daily_revenue),
        order_count: Number(salesSummary.rows[0].daily_order_count),
        gallon_count: Number(salesSummary.rows[0].daily_gallon_count)
      },
      weekly: {
        revenue: Number(salesSummary.rows[0].weekly_revenue),
        order_count: Number(salesSummary.rows[0].weekly_order_count),
        gallon_count: Number(salesSummary.rows[0].weekly_gallon_count)
      }
    },
    ...totals.rows[0], tank: tank.rows[0] || null
  }, "Overview loaded.");
}

function inventoryCode(containerType) {
  return ["Slim", "Round", "Mini", "Bottle"].includes(containerType) ? containerType : null;
}

export async function posSale(req, res) {
  const customerName = validateCustomerName(req.body.customer_name);
  const customerPhone = validateCustomerPhone(req.body.customer_phone);
  requireFields(req.body, ["product_id", "quantity"]);
  const quantity = Number(req.body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1) throw new ApiError(422, "quantity must be a positive whole number.");
  const rawMode = String(req.body.containerMode ?? req.body.container_mode ??
    req.body.container_option ?? req.body.containerOption ?? req.body.gallonOption ?? "").trim().toLowerCase();
  const containerMode = rawMode === "borrow" || rawMode === "borrow container" ? "borrow"
    : rawMode === "own" || rawMode === "own container" || rawMode === "own gallon" ? "own"
      : null;
  if (!containerMode) throw new ApiError(422, "Choose Own Container or Borrow Container.");
  const containerOption = containerMode === "borrow" ? "Borrow" : "Own Gallon";
  const fulfillmentValues = [req.body.fulfillment, req.body.deliveryMethod, req.body.fulfillment_type]
    .filter(Boolean)
    .map(value => String(value).trim().toLowerCase());
  const isDelivery = fulfillmentValues.some(value => value.includes("deliver"));
  const fulfillment = isDelivery
    ? "Home delivery"
    : "Store pickup";
  const deliveryAddress = fulfillment === "Home delivery" ? String(req.body.delivery_address || req.body.address || "").trim() : null;
  if (fulfillment === "Home delivery" && !deliveryAddress) throw new ApiError(422, "A delivery address is required.");
  const deliveryFee = isDelivery ? 5 : 0;

  if (usesJsonStore()) {
    const result = await updateJsonStore(data => {
      const product = data.products.find(item => item.id === Number(req.body.product_id) && item.is_active);
      if (!product) throw new ApiError(404, "Product not found.");
      const gallons = Number(product.volume_in_gallons) * quantity;
      const deductionPlan = buildOrderInventoryDeductionPlan(data.inventory, { quantity, container_option: containerOption }, product.container_type);
      if (deductionPlan.containerItem && Number(deductionPlan.containerItem.quantity) < quantity) {
        throw new ApiError(409, `Insufficient ${deductionPlan.containerItem.item_name} inventory.`);
      }
      const tank = data.tank_status;
      if (Number(tank.current_level) < gallons) throw new ApiError(409, "Insufficient water in the active tank.");
      const riders = isDelivery ? data.users.filter(user => user.role === "rider" && user.is_active)
        .map(user => ({ user, load: data.orders.filter(item => item.rider_id === user.id && item.status !== "Delivered").length }))
        .sort((left, right) => left.load - right.load || left.user.id - right.user.id) : [];
      const riderId = riders[0]?.user.id || null;
      const unitPrice = Number(product.pickup_price);
      const createdAt = new Date().toISOString();
      const order = {
        id: data.counters.order++, order_code: createOrderCode("POS"), customer_id: null,
        customer_name: customerName, order_type: "Walk-in", container_option: containerOption,
        container_mode: containerMode, container_stock_deducted: false,
        product_id: product.id, quantity, customer_phone: customerPhone || null, delivery_address: deliveryAddress,
        total_amount: unitPrice * quantity + deliveryFee,
        payment_status: true, fulfillment_type: fulfillment, rider_id: riderId, status: "Pending", rating: null,
        inventoryDeducted: false, source: "Walk-in POS", paymentStatus: "Paid in Store",
        fulfillment: isDelivery ? "delivery" : "pickup", created_at: createdAt
      };
      data.orders.push(order);
      if (containerOption === "Borrow") {
        const customer = data.users.find(user =>
          user.role === "customer" && normalizePhone(user.phone) === normalizePhone(customerPhone)
        );
        data.borrowed_containers.push({
          id: data.counters.borrowed++, customer_id: customer?.id ?? null, order_id: order.id,
          customer_name: customerName, customer_phone: customerPhone || null,
          container_size: product.container_type, quantity, date_borrowed: order.created_at,
          returned_quantity: 0, is_returned: false, date_returned: null, source: "Walk-in"
        });
      }
      return {
        sale: order,
        inventory: data.inventory
      };
    });
    await Promise.all([
      notifyRole("washer", {
        title: "New refill batch",
        message: `Paid walk-in order ${result.sale.order_code} is queued for washing and refill.`,
        type: "refill_queue",
        orderId: result.sale.id
      }),
      result.sale.rider_id ? notifyUsers([result.sale.rider_id], {
        title: "Walk-in delivery assigned",
        message: `Paid walk-in order ${result.sale.order_code} is queued for refill before delivery to ${result.sale.delivery_address}.`,
        type: "delivery_assigned",
        orderId: result.sale.id
      }) : Promise.resolve()
    ]);
    return ok(res, { ...result.sale, inventory: result.inventory }, "POS sale recorded.", 201);
  }

  const saleResult = await withTransaction(async client => {
    const { rows: products } = await client.query("SELECT * FROM products WHERE id = $1 AND is_active = TRUE", [req.body.product_id]);
    if (!products[0]) throw new ApiError(404, "Product not found.");
    const product = products[0];
    const gallons = Number(product.volume_in_gallons) * quantity;
    const { rows: inventory } = await client.query("SELECT * FROM inventory FOR UPDATE");
    const deductionPlan = buildOrderInventoryDeductionPlan(inventory, { quantity, container_option: containerOption }, product.container_type);
    if (deductionPlan.containerItem && Number(deductionPlan.containerItem.quantity) < quantity) {
      throw new ApiError(409, `Insufficient ${deductionPlan.containerItem.item_name} inventory.`);
    }
    const tank = await client.query("SELECT * FROM tank_status WHERE id = 1 FOR UPDATE");
    if (!tank.rows[0] || Number(tank.rows[0].current_level) < gallons) throw new ApiError(409, "Insufficient water in the active tank.");
    const unitPrice = Number(product.pickup_price);
    const total = unitPrice * quantity + deliveryFee;
    const code = createOrderCode("POS");
    const riderId = isDelivery ? await leastLoadedActiveRider(client) : null;
    const { rows } = await client.query(
      `INSERT INTO orders (order_code, customer_name, customer_phone, order_type, container_option, container_mode,
       container_stock_deducted, product_id, quantity, delivery_address, total_amount, payment_status,
       fulfillment_type, rider_id, status, inventory_deducted)
       VALUES ($1, $2, $3, 'Walk-in', $4, $5, FALSE, $6, $7, $8, $9, TRUE, $10, $11, 'Pending', FALSE) RETURNING *`,
      [code, customerName, customerPhone || null, containerOption, containerMode, product.id, quantity, deliveryAddress, total, fulfillment, riderId]
    );
    if (containerOption === "Borrow") {
      await client.query(
        `INSERT INTO borrowed_containers
         (customer_id, order_id, customer_name, customer_phone, container_size, quantity, source)
         VALUES ((SELECT id FROM users WHERE role = 'customer' AND ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql("$1")} LIMIT 1), $2, $3, $1, $4, $5, 'Walk-in')`,
        [customerPhone || null, rows[0].id, customerName, product.container_type, quantity]
      );
    }
    return {
      sale: {
        ...rows[0], inventoryDeducted: false,
        source: "Walk-in POS", paymentStatus: "Paid in Store",
        fulfillment: isDelivery ? "delivery" : "pickup"
      },
      inventory
    };
  });
  await Promise.all([
    notifyRole("washer", {
      title: "New refill batch",
      message: `Paid walk-in order ${saleResult.sale.order_code} is queued for washing and refill.`,
      type: "refill_queue",
      orderId: saleResult.sale.id
    }),
    saleResult.sale.rider_id ? notifyUsers([saleResult.sale.rider_id], {
      title: "Walk-in delivery assigned",
      message: `Paid walk-in order ${saleResult.sale.order_code} is queued for refill before delivery to ${saleResult.sale.delivery_address}.`,
      type: "delivery_assigned",
      orderId: saleResult.sale.id
    }) : Promise.resolve()
  ]);
  return ok(res, { ...saleResult.sale, inventory: saleResult.inventory }, "POS sale recorded.", 201);
}

export async function assignRider(req, res) {
  if (!Object.hasOwn(req.body, "rider_id")) throw new ApiError(422, "rider_id is required; use null to unassign the rider.");
  if (usesJsonStore()) {
    const result = await updateJsonStore(data => {
      const order = data.orders.find(item => item.id === Number(req.params.id));
      if (!order) return { error: "order" };
      const riderId = req.body.rider_id === null ? null : Number(req.body.rider_id);
      if (riderId !== null && !data.users.some(user => user.id === riderId && user.role === "rider" && user.is_active)) return { error: "rider" };
      order.rider_id = riderId;
      return { order };
    });
    if (result.error === "order") throw new ApiError(404, "Order not found.");
    if (result.error === "rider") throw new ApiError(404, "Active rider not found.");
    return ok(res, result.order, "Rider assignment updated.");
  }
  if (req.body.rider_id !== null) {
    const { rows: riders } = await pool.query("SELECT id FROM users WHERE id = $1 AND role = 'rider' AND is_active = TRUE", [req.body.rider_id]);
    if (!riders[0]) throw new ApiError(404, "Active rider not found.");
  }
  const { rows } = await pool.query("UPDATE orders SET rider_id = $1 WHERE id = $2 RETURNING *", [req.body.rider_id, req.params.id]);
  if (!rows[0]) throw new ApiError(404, "Order not found.");
  return ok(res, rows[0], "Rider assigned.");
}

export async function adminUpdateOrderStatus(req, res) {
  if (!ORDER_STATUSES.includes(req.body.status)) throw new ApiError(422, "Invalid order status.");
  if (usesJsonStore()) {
    const order = await updateJsonStore(data => {
      const current = data.orders.find(item => item.id === Number(req.params.id));
      if (!current) return null;
      current.status = req.body.status;
      if (req.body.status === "Delivered" || req.body.status === "Completed") {
        current.payment_status = true;
        current.delivered_at = new Date().toISOString();
      }
      return current;
    });
    if (!order) throw new ApiError(404, "Order not found.");
    if (order.customer_id) await notifyUsers([order.customer_id], {
      title: `Order ${req.body.status}`, message: `Your order ${order.order_code} is now ${req.body.status.toLowerCase()}.`,
      type: "order_status", orderId: order.id
    });
    if (req.body.status === "Ready" && order.rider_id) await notifyUsers([order.rider_id], {
      title: "Delivery ready", message: `Order ${order.order_code} is ready. Destination: ${order.delivery_address || "Store pickup"}.`,
      type: "delivery_ready", orderId: order.id
    });
    return ok(res, order, "Order status updated.");
  }
  const { rows } = await pool.query(
    `UPDATE orders SET status = $1, payment_status = CASE WHEN $1 IN ('Delivered', 'Completed') THEN TRUE ELSE payment_status END,
     delivered_at = CASE WHEN $1 IN ('Delivered', 'Completed') THEN NOW() ELSE delivered_at END
     WHERE id = $2 RETURNING *`,
    [req.body.status, req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, "Order not found.");
  if (rows[0].customer_id) await notifyUsers([rows[0].customer_id], {
    title: `Order ${req.body.status}`,
    message: `Your order ${rows[0].order_code} is now ${req.body.status.toLowerCase()}.`,
    type: "order_status",
    orderId: rows[0].id
  });
  if (req.body.status === "Ready" && rows[0].rider_id) await notifyUsers([rows[0].rider_id], {
    title: "Delivery ready",
    message: `Order ${rows[0].order_code} is ready. Destination: ${rows[0].delivery_address || "Store pickup"}.`,
    type: "delivery_ready",
    orderId: rows[0].id
  });
  return ok(res, rows[0], "Order status updated.");
}

export async function listInventory(_req, res) {
  if (usesJsonStore()) return ok(res, await readJsonStore(data => data.inventory), "Inventory loaded.");
  const { rows } = await pool.query("SELECT * FROM inventory ORDER BY item_name");
  return ok(res, rows, "Inventory loaded.");
}

export async function updateInventory(req, res) {
  const allowed = ["item_name", "quantity", "min_stock", "max_stock"];
  const fields = allowed.filter(field => Object.hasOwn(req.body, field));
  if (!fields.length) throw new ApiError(422, "Provide inventory fields to update.");
  for (const field of ["quantity", "min_stock", "max_stock"]) {
    if (Object.hasOwn(req.body, field) && (!Number.isInteger(Number(req.body[field])) || Number(req.body[field]) < 0)) {
      throw new ApiError(422, `${field} must be a non-negative whole number.`);
    }
  }
  const currentInventory = usesJsonStore()
    ? await readJsonStore(data => data.inventory.find(item => item.id === Number(req.params.id)) || null)
    : (await pool.query("SELECT * FROM inventory WHERE id = $1", [req.params.id])).rows[0];
  if (!currentInventory) throw new ApiError(404, "Inventory item not found.");
  const nextMin = Number(req.body.min_stock ?? currentInventory.min_stock);
  const nextMax = Number(req.body.max_stock ?? currentInventory.max_stock);
  if (nextMax < nextMin) throw new ApiError(422, "Maximum stock must be greater than or equal to minimum stock.");
  if (usesJsonStore()) {
    const result = await updateJsonStore(data => {
      const item = data.inventory.find(record => record.id === Number(req.params.id));
      if (!item) return null;
      const previousQuantity = item.quantity;
      for (const field of fields) item[field] = req.body[field];
      item.updated_at = new Date().toISOString();
      return { item, crossedLowStock: previousQuantity > item.min_stock && item.quantity <= item.min_stock };
    });
    if (!result) throw new ApiError(404, "Inventory item not found.");
    if (result.crossedLowStock) await notifyRole("admin", { title: "Low inventory", message: `${result.item.item_name} is below its minimum stock level.`, type: "low_stock" });
    return ok(res, result.item, "Inventory updated.");
  }
  const { rows: before } = await pool.query("SELECT quantity, min_stock, item_name FROM inventory WHERE id = $1", [req.params.id]);
  if (!before[0]) throw new ApiError(404, "Inventory item not found.");
  const values = fields.map(field => req.body[field]);
  const assignments = fields.map((field, index) => `${field} = $${index + 1}`).join(", ");
  values.push(req.params.id);
  const { rows } = await pool.query(
    `UPDATE inventory SET ${assignments}, updated_at = NOW() WHERE id = $${values.length} RETURNING *`, values
  );
  if (!rows[0]) throw new ApiError(404, "Inventory item not found.");
  if (Number(before[0].quantity) > Number(rows[0].min_stock) && Number(rows[0].quantity) <= Number(rows[0].min_stock)) {
    await notifyRole("admin", { title: "Low inventory", message: `${rows[0].item_name} is below its minimum stock level.`, type: "low_stock" });
  }
  return ok(res, rows[0], "Inventory updated.");
}

export async function updateTankThreshold(req, res) {
  const threshold = Number(req.body.low_level_threshold_pct);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw new ApiError(422, "Tank threshold must be between 0 and 100 percent.");
  if (usesJsonStore()) {
    const tank = await updateJsonStore(data => {
      data.tank_status.low_level_threshold_pct = threshold;
      data.tank_status.updated_at = new Date().toISOString();
      return data.tank_status;
    });
    return ok(res, tank, "Tank alert threshold updated.");
  }
  const { rows } = await pool.query("UPDATE tank_status SET low_level_threshold_pct = $1, updated_at = NOW() WHERE id = 1 RETURNING *", [threshold]);
  if (!rows[0]) throw new ApiError(404, "Tank status has not been initialized.");
  return ok(res, rows[0], "Tank alert threshold updated.");
}

export async function listBorrowed(_req, res) {
  if (usesJsonStore()) {
    const borrowed = await readJsonStore(data => data.borrowed_containers
      .slice()
      .sort((left, right) => String(right.date_borrowed).localeCompare(String(left.date_borrowed)))
      .map(record => ({ ...record, source: record.source || (record.order_id == null ? "Walk-in" : "Online Order") })));
    return ok(res, borrowed, "Borrowed containers loaded.");
  }
  const { rows } = await pool.query(
    `SELECT borrowed.*, COALESCE(borrowed.source, CASE WHEN borrowed.order_id IS NULL THEN 'Walk-in' ELSE 'Online Order' END) AS source
     FROM borrowed_containers AS borrowed ORDER BY borrowed.date_borrowed DESC`
  );
  return ok(res, rows, "Borrowed containers loaded.");
}

export async function createBorrowedContainer(req, res) {
  const customerName = validateCustomerName(req.body.customer_name);
  const phone = validateCustomerPhone(req.body.customer_phone);
  requireFields(req.body, ["container_size", "quantity"]);
  const size = String(req.body.container_size).trim();
  const quantity = Number(req.body.quantity);
  const code = inventoryCode(size);
  if (!customerName || customerName.length > 160 || phone.length > 32 || !code ||
      !Number.isInteger(quantity) || quantity < 1) {
    throw new ApiError(422, "Enter a valid customer, container size, and whole-number quantity.");
  }
  const created = usesJsonStore()
    ? await updateJsonStore(data => {
      const stock = data.inventory.find(item => item.item_code === code);
      if (!stock || Number(stock.quantity) < quantity) throw new ApiError(409, `Insufficient ${size} container inventory.`);
      const customer = phone ? data.users.find(user =>
        user.role === "customer" && normalizePhone(user.phone) === normalizePhone(phone)
      ) : null;
      stock.quantity = Number(stock.quantity) - quantity;
      stock.updated_at = new Date().toISOString();
      const record = {
        id: data.counters.borrowed++, customer_id: customer?.id ?? null,
        customer_name: customerName, customer_phone: phone || null,
        container_size: size, quantity, returned_quantity: 0,
        date_borrowed: new Date().toISOString(), is_returned: false,
        date_returned: null, source: "Walk-in"
      };
      data.borrowed_containers.push(record);
      return record;
    })
    : await withTransaction(async client => {
      const { rows } = await client.query(
        `UPDATE inventory SET quantity = quantity - $1, updated_at = NOW()
         WHERE item_code = $2 AND quantity >= $1 RETURNING id`,
        [quantity, code]
      );
      if (!rows[0]) throw new ApiError(409, `Insufficient ${size} container inventory.`);
      const { rows: records } = await client.query(
        `INSERT INTO borrowed_containers
         (customer_id, customer_name, customer_phone, container_size, quantity, source)
         VALUES ((SELECT id FROM users WHERE role = 'customer' AND ${normalizedPhoneSql("phone")} = ${normalizedPhoneSql("$1")} LIMIT 1), $2, $1, $3, $4, 'Walk-in')
         RETURNING *`,
        [phone || null, customerName, size, quantity]
      );
      return records[0];
    });
  return ok(res, created, "Borrowed container logged.", 201);
}

export async function returnBorrowed(req, res) {
  const result = usesJsonStore()
    ? await updateJsonStore(data => {
      const record = data.borrowed_containers.find(item => item.id === Number(req.params.id) && !item.is_returned);
      if (!record) return null;
      const customer = record.customer_id == null && record.customer_phone
        ? data.users.find(user => user.phone === record.customer_phone && user.role === "customer")
        : data.users.find(user => Number(user.id) === Number(record.customer_id));
      if (record.customer_id == null && customer) record.customer_id = customer.id;
      const remaining = Math.max(0, Number(record.quantity) - Number(record.returned_quantity || 0));
      const code = inventoryCode(record.container_size);
      const stock = data.inventory.find(item => item.item_code === code);
      if (!code || !stock) throw new ApiError(409, "Container inventory is not configured for this item.");
      stock.quantity = Number(stock.quantity) + remaining;
      stock.updated_at = new Date().toISOString();
      record.returned_quantity = Number(record.quantity);
      record.is_returned = true;
      record.date_returned = stock.updated_at;
      let requestQuantityApplied = remaining;
      const pendingRequests = data.container_return_requests
        .filter(request => Number(request.customer_id) === Number(record.customer_id) && request.status === "Pending")
        .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || Number(left.id) - Number(right.id));
      for (const request of pendingRequests) {
        if (requestQuantityApplied <= 0) break;
        const requested = Number(request.quantity);
        const applied = Math.min(requested, requestQuantityApplied);
        requestQuantityApplied -= applied;
        if (applied >= requested) {
          request.status = "Completed";
          request.returned_at = record.date_returned;
          request.returned_by_user_id = Number(req.user.id);
        } else {
          request.quantity = requested - applied;
        }
      }
      return { record, returnedQuantity: remaining, customerId: record.customer_id };
    })
    : await withTransaction(async client => {
      const { rows } = await client.query(
        `SELECT * FROM borrowed_containers
         WHERE id = $1 AND is_returned = FALSE
         FOR UPDATE`,
        [req.params.id]
      );
      if (!rows[0]) return null;
      const record = rows[0];
      let customerId = record.customer_id;
      if (customerId == null && record.customer_phone) {
        const { rows: customers } = await client.query(
          "SELECT id FROM users WHERE phone = $1 AND role = 'customer' LIMIT 1",
          [record.customer_phone]
        );
        customerId = customers[0]?.id ?? null;
        if (customerId != null) {
          await client.query("UPDATE borrowed_containers SET customer_id = $1 WHERE id = $2", [customerId, record.id]);
        }
      }
      const remaining = Math.max(0, Number(record.quantity) - Number(record.returned_quantity || 0));
      const code = inventoryCode(record.container_size);
      if (!code) throw new ApiError(409, "Container inventory is not configured for this item.");
      const { rowCount } = await client.query(
        "UPDATE inventory SET quantity = quantity + $1, updated_at = NOW() WHERE item_code = $2",
        [remaining, code]
      );
      if (!rowCount) throw new ApiError(409, "Container inventory is not configured for this item.");
      if (customerId != null) {
        const { rows: requests } = await client.query(
          `SELECT * FROM container_return_requests
           WHERE customer_id = $1 AND status = 'Pending'
           ORDER BY created_at, id FOR UPDATE`,
          [customerId]
        );
        let requestQuantityApplied = remaining;
        for (const request of requests) {
          if (requestQuantityApplied <= 0) break;
          const requested = Number(request.quantity);
          const applied = Math.min(requested, requestQuantityApplied);
          requestQuantityApplied -= applied;
          if (applied >= requested) {
            await client.query(
              `UPDATE container_return_requests
               SET status = 'Completed', returned_at = NOW(), returned_by_user_id = $1 WHERE id = $2`,
              [req.user.id, request.id]
            );
          } else {
            await client.query(
              "UPDATE container_return_requests SET quantity = $1 WHERE id = $2",
              [requested - applied, request.id]
            );
          }
        }
      }
      const { rows: updated } = await client.query(
        `UPDATE borrowed_containers
         SET returned_quantity = quantity, is_returned = TRUE, date_returned = NOW()
         WHERE id = $1 RETURNING *`,
        [record.id]
      );
      return { record: updated[0], returnedQuantity: remaining, customerId };
    });
  if (!result) throw new ApiError(404, "Unreturned container record not found.");
  if (result.customerId != null && result.returnedQuantity > 0) {
    await notifyUsers([result.customerId], {
      title: "Container Return Confirmed",
      message: `${result.returnedQuantity} borrowed gallon${result.returnedQuantity === 1 ? "" : "s"} have been marked as returned.`,
      type: "container_return_completed"
    });
  }
  return ok(res, result.record, "Container return recorded.");
}

export async function listExpenses(_req, res) {
  const { rows } = await pool.query("SELECT * FROM expenses ORDER BY date_incurred DESC, id DESC");
  return ok(res, rows, "Expenses loaded.");
}

export async function createExpense(req, res) {
  requireFields(req.body, ["category", "description", "amount"]);
  const categories = ["Maintenance", "Filters", "Utilities", "Lab tests", "Supplies", "Other"];
  const amount = Number(req.body.amount);
  if (!categories.includes(req.body.category) || !Number.isFinite(amount) || amount < 0) throw new ApiError(422, "Invalid expense category or amount.");
  const { rows } = await pool.query(
    `INSERT INTO expenses (category, description, amount, date_incurred, logged_by_admin_id)
     VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5) RETURNING *`,
    [req.body.category, req.body.description, amount, req.body.date_incurred || null, req.user.id]
  );
  return ok(res, rows[0], "Expense recorded.", 201);
}

export const ALLOWED_STAFF_ROLES = ["rider", "washer", "admin", "staff"];

export function isStaffRole(role) {
  const normalized = String(role || "").trim().toLowerCase();
  return ALLOWED_STAFF_ROLES.includes(normalized) && normalized !== "customer";
}

const PAYROLL_STAFF_ROLES = new Set(["admin", "rider", "washer"]);

function manilaDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(value);
  const part = type => parts.find(item => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function payrollStartDate(rawDays) {
  if (rawDays === "all") return null;
  const today = manilaDateKey();
  if (rawDays === "month") return `${today.slice(0, 7)}-01`;
  const days = rawDays === "today" ? 1 : Number(rawDays || 7);
  if (!Number.isInteger(days) || days < 1 || days > 3660) {
    throw new ApiError(422, "Payroll period must be today, month, all, or a positive number of days.");
  }
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - days + 1)).toISOString().slice(0, 10);
}

function payrollEventDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? manilaDateKey(date) : null;
}

function isInPayrollPeriod(value, cutoffDate) {
  if (!cutoffDate) return true;
  const eventDate = payrollEventDate(value);
  return Boolean(eventDate && eventDate >= cutoffDate);
}

function attendanceConflict() {
  return new ApiError(409, "Attendance is already recorded for today or there is an open shift to clock out.");
}

export async function todayAttendance(req, res) {
  const staffId = Number(req.user.id);
  const today = manilaDateKey();
  if (usesJsonStore()) {
    const result = await readJsonStore(data => {
      const logs = (data.attendance_logs || []).filter(log =>
        Number(log.staff_id) === staffId &&
        (log.work_date === today || !log.clock_out_at)
      ).sort((left, right) =>
        String(right.clock_in_at || right.clockInAt || right.work_date || right.id || "").localeCompare(
          String(left.clock_in_at || left.clockInAt || left.work_date || left.id || "")
        )
      );
      return {
        work_date: today,
        current: logs.find(log => !log.clock_out_at) || null,
        clocked_out_today: logs.some(log => log.work_date === today && log.clock_out_at)
      };
    });
    return ok(res, result, "Attendance status loaded.");
  }
  const { rows } = await pool.query(
    `SELECT id, staff_id, work_date, clock_in_at, clock_out_at
     FROM attendance_logs
     WHERE staff_id = $1 AND (work_date = $2::date OR clock_out_at IS NULL)
     ORDER BY clock_in_at DESC`, [staffId, today]
  );
  return ok(res, {
    work_date: today,
    current: rows.find(log => !log.clock_out_at) || null,
    clocked_out_today: rows.some(log => String(log.work_date).slice(0, 10) === today && log.clock_out_at)
  }, "Attendance status loaded.");
}

export async function clockIn(req, res) {
  const staffId = Number(req.user.id);
  const now = new Date();
  const timestamp = now.toISOString();
  const workDate = manilaDateKey(now);
  if (usesJsonStore()) {
    const log = await updateJsonStore(data => {
      if (!Array.isArray(data.attendance_logs)) data.attendance_logs = [];
      if (data.attendance_logs.some(item =>
        Number(item.staff_id) === staffId && (!item.clock_out_at || item.work_date === workDate)
      )) throw attendanceConflict();
      const record = {
        id: data.counters.attendance_log++, staff_id: staffId, work_date: workDate,
        clock_in_at: timestamp, clock_out_at: null, created_at: timestamp, updated_at: timestamp
      };
      data.attendance_logs.push(record);
      return record;
    });
    return ok(res, log, "Clocked in.", 201);
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO attendance_logs (staff_id, work_date, clock_in_at)
       VALUES ($1, $2::date, $3::timestamptz) RETURNING *`, [staffId, workDate, timestamp]
    );
    return ok(res, rows[0], "Clocked in.", 201);
  } catch (error) {
    if (error.code === "23505") throw attendanceConflict();
    throw error;
  }
}

export async function clockOut(req, res) {
  const staffId = Number(req.user.id);
  const timestamp = new Date().toISOString();
  if (usesJsonStore()) {
    const log = await updateJsonStore(data => {
      const current = (data.attendance_logs || [])
        .filter(item => Number(item.staff_id) === staffId && !item.clock_out_at)
        .sort((left, right) =>
          String(right.clock_in_at || right.clockInAt || right.work_date || right.id || "").localeCompare(
            String(left.clock_in_at || left.clockInAt || left.work_date || left.id || "")
          )
        )[0];
      if (!current) throw new ApiError(409, "There is no open attendance shift to clock out.");
      current.clock_out_at = timestamp;
      current.updated_at = timestamp;
      return current;
    });
    return ok(res, log, "Clocked out.");
  }
  const { rows } = await pool.query(
    `UPDATE attendance_logs SET clock_out_at = $1::timestamptz, updated_at = $1::timestamptz
     WHERE id = (
       SELECT id FROM attendance_logs WHERE staff_id = $2 AND clock_out_at IS NULL
       ORDER BY clock_in_at DESC LIMIT 1
     ) RETURNING *`, [timestamp, staffId]
  );
  if (!rows[0]) throw new ApiError(409, "There is no open attendance shift to clock out.");
  return ok(res, rows[0], "Clocked out.");
}

export async function payroll(req, res) {
  const rawDays = req.query.days;
  const cutoffDate = payrollStartDate(rawDays);

  if (usesJsonStore()) {
    const list = await readJsonStore(data => {
      const staffUsers = (data.users || []).filter(u =>
        u.is_active !== false && PAYROLL_STAFF_ROLES.has(String(u.role || "").toLowerCase())
      );
      const products = new Map((data.products || []).map(product => [Number(product.id), Number(product.volume_in_gallons) || 0]));
      return staffUsers.map(u => {
        const pc = (data.payroll_config || []).find(cfg => Number(cfg.staff_id) === Number(u.id)) || {};
        const roleLower = String(u.role || "").toLowerCase();
        const isRider = roleLower === "rider";
        const isWasher = roleLower === "washer";
        const defaultWage = roleLower === "admin" ? 500 : (isRider || roleLower === "washer" ? 400 : 350);
        const commissionRate = isRider ? Number(pc.delivery_commission_rate ?? 10) : 0;
        const washerBonusRate = isWasher ? Number(pc.washer_production_bonus_rate ?? 2) : 0;
        const dailyWage = Number(pc.daily_wage !== undefined ? pc.daily_wage : defaultWage);
        const attendanceDates = new Set((data.attendance_logs || [])
          .filter(log => Number(log.staff_id) === Number(u.id) && (!cutoffDate || log.work_date >= cutoffDate))
          .map(log => log.work_date));
        const attendanceDays = attendanceDates.size;
        const daysWorkedOverride = pc.days_worked_override === undefined || pc.days_worked_override === null
          ? null : Number(pc.days_worked_override);
        const daysWorked = daysWorkedOverride === null ? attendanceDays : daysWorkedOverride;

        let totalDeliveredGallons = 0;
        let completedDeliveries = 0;
        let accruedCommission = 0;
        const dailyMap = {};
        let totalRefilledGallons = 0;
        let completedRefills = 0;
        let accruedProductionBonus = 0;
        const productionDailyMap = {};

        if (isRider) {
          const riderCompletedOrders = (data.orders || []).filter(o =>
            Number(o.rider_id) === Number(u.id) &&
            (o.status === "Delivered" || o.status === "Completed") &&
            o.fulfillment_type === "Home delivery" &&
            isInPayrollPeriod(o.delivered_at || o.created_at, cutoffDate)
          );

          completedDeliveries = riderCompletedOrders.length;
          riderCompletedOrders.forEach(o => {
            const gallons = (products.get(Number(o.product_id)) || 0) * (Number(o.quantity) || 0);
            totalDeliveredGallons += gallons;
            const eventDate = o.delivered_at || o.created_at;
            const dStr = payrollEventDate(eventDate) || "unknown";
            if (!dailyMap[dStr]) dailyMap[dStr] = { date: dStr, completed_orders: 0, gallons: 0, commission: 0 };
            dailyMap[dStr].completed_orders += 1;
            dailyMap[dStr].gallons += gallons;
            dailyMap[dStr].commission += gallons * commissionRate;
          });
          accruedCommission = totalDeliveredGallons * commissionRate;
        }

        if (isWasher) {
          const completedOrderIds = new Set((data.orders || [])
            .filter(order => ["Ready", "Completed", "Delivered"].includes(order.status))
            .map(order => String(order.id)));
          const productionLogs = (data.tank_logs || []).filter(log =>
            log.event_type === "production" &&
            log.order_id !== null && log.order_id !== undefined &&
            Number(log.performed_by_user_id) === Number(u.id) &&
            completedOrderIds.has(String(log.order_id)) &&
            isInPayrollPeriod(log.created_at || log.createdAt, cutoffDate)
          );
          completedRefills = productionLogs.length;
          productionLogs.forEach(log => {
            const gallons = Number(log.gallons) || 0;
            totalRefilledGallons += gallons;
            const dStr = payrollEventDate(log.created_at || log.createdAt) || "unknown";
            if (!productionDailyMap[dStr]) {
              productionDailyMap[dStr] = { date: dStr, completed_orders: 0, gallons: 0, commission: 0 };
            }
            productionDailyMap[dStr].completed_orders += 1;
            productionDailyMap[dStr].gallons += gallons;
            productionDailyMap[dStr].commission += gallons * washerBonusRate;
          });
          accruedProductionBonus = totalRefilledGallons * washerBonusRate;
        }

        const basePay = daysWorked * dailyWage;
        const totalPay = basePay + accruedCommission + accruedProductionBonus;
        const dailyBreakdown = Object.values(dailyMap).sort((a, b) =>
          String(b.date || b.created_at || b.id || "").localeCompare(String(a.date || a.created_at || a.id || ""))
        );
        const productionBreakdown = Object.values(productionDailyMap).sort((a, b) =>
          String(b.date || b.created_at || b.id || "").localeCompare(String(a.date || a.created_at || a.id || ""))
        );

        return {
          staff_id: u.id,
          full_name: u.full_name,
          email: u.email,
          phone: u.phone || "",
          role: u.role,
          is_active: u.is_active !== false,
          daily_wage: dailyWage,
          delivery_commission_rate: commissionRate,
          washer_production_bonus_rate: washerBonusRate,
          attendance_days: attendanceDays,
          days_worked_override: daysWorkedOverride,
          days_worked: daysWorked,
          completed_deliveries: completedDeliveries,
          total_delivered_gallons: totalDeliveredGallons,
          accrued_commission: accruedCommission,
          completed_refills: completedRefills,
          total_refilled_gallons: totalRefilledGallons,
          accrued_production_bonus: accruedProductionBonus,
          base_pay: basePay,
          total_pay: totalPay,
          daily_breakdown: dailyBreakdown,
          production_breakdown: productionBreakdown
        };
      }).sort((a, b) =>
        String(a.fullName || a.full_name || a.name || a.email || a.id || "").localeCompare(
          String(b.fullName || b.full_name || b.name || b.email || b.id || "")
        )
      );
    });
    return ok(res, list, "Payroll loaded.");
  }

  const queryParams = cutoffDate ? [cutoffDate] : [];
  const attendancePeriodFilter = cutoffDate ? ">= $1::date" : "IS NOT NULL";
  const deliveryPeriodFilter = cutoffDate
    ? ">= ($1::date::timestamp AT TIME ZONE 'Asia/Manila')"
    : "IS NOT NULL";
  const { rows } = await pool.query(
    `WITH attendance AS (
       SELECT staff_id, COUNT(DISTINCT work_date)::int AS attendance_days
       FROM attendance_logs WHERE work_date ${attendancePeriodFilter}
       GROUP BY staff_id
     ), deliveries AS (
       SELECT o.rider_id AS staff_id, COUNT(o.id)::int AS completed_deliveries,
         COALESCE(SUM(o.quantity * p.volume_in_gallons), 0) AS total_delivered_gallons
       FROM orders o JOIN products p ON p.id = o.product_id
       WHERE o.status IN ('Delivered', 'Completed') AND o.fulfillment_type = 'Home delivery'
         AND COALESCE(o.delivered_at, o.created_at) ${deliveryPeriodFilter}
       GROUP BY o.rider_id
     ), washer_production AS (
       SELECT tl.performed_by_user_id AS staff_id, COUNT(DISTINCT o.id)::int AS completed_refills,
         COALESCE(SUM(tl.gallons), 0) AS total_refilled_gallons
       FROM tank_logs tl JOIN orders o ON o.id = tl.order_id
       WHERE tl.event_type = 'production' AND tl.performed_by_user_id IS NOT NULL
         AND o.status IN ('Ready', 'Completed', 'Delivered')
         AND tl.created_at ${deliveryPeriodFilter}
       GROUP BY tl.performed_by_user_id
     )
     SELECT u.id AS staff_id, u.full_name, u.email, u.phone, u.role, u.is_active,
       COALESCE(pc.daily_wage, CASE WHEN LOWER(u.role) = 'admin' THEN 500 ELSE 400 END) AS daily_wage,
       CASE WHEN LOWER(u.role) = 'rider' THEN COALESCE(pc.delivery_commission_rate, 10) ELSE 0 END AS delivery_commission_rate,
       CASE WHEN LOWER(u.role) = 'washer' THEN COALESCE(pc.washer_production_bonus_rate, 2) ELSE 0 END AS washer_production_bonus_rate,
       COALESCE(attendance.attendance_days, 0)::int AS attendance_days,
       pc.days_worked_override,
       COALESCE(pc.days_worked_override, attendance.attendance_days, 0)::int AS days_worked,
       CASE WHEN LOWER(u.role) = 'rider' THEN COALESCE(deliveries.completed_deliveries, 0) ELSE 0 END AS completed_deliveries,
       CASE WHEN LOWER(u.role) = 'rider' THEN COALESCE(deliveries.total_delivered_gallons, 0) ELSE 0 END AS total_delivered_gallons,
       CASE WHEN LOWER(u.role) = 'rider'
         THEN COALESCE(deliveries.total_delivered_gallons, 0) * COALESCE(pc.delivery_commission_rate, 10)
         ELSE 0 END AS accrued_commission,
       CASE WHEN LOWER(u.role) = 'washer' THEN COALESCE(washer_production.completed_refills, 0) ELSE 0 END AS completed_refills,
       CASE WHEN LOWER(u.role) = 'washer' THEN COALESCE(washer_production.total_refilled_gallons, 0) ELSE 0 END AS total_refilled_gallons,
       CASE WHEN LOWER(u.role) = 'washer'
         THEN COALESCE(washer_production.total_refilled_gallons, 0) * COALESCE(pc.washer_production_bonus_rate, 2)
         ELSE 0 END AS accrued_production_bonus,
       COALESCE(pc.daily_wage, CASE WHEN LOWER(u.role) = 'admin' THEN 500 ELSE 400 END)
         * COALESCE(pc.days_worked_override, attendance.attendance_days, 0) AS base_pay,
       COALESCE(pc.daily_wage, CASE WHEN LOWER(u.role) = 'admin' THEN 500 ELSE 400 END)
         * COALESCE(pc.days_worked_override, attendance.attendance_days, 0)
         + CASE WHEN LOWER(u.role) = 'rider'
           THEN COALESCE(deliveries.total_delivered_gallons, 0) * COALESCE(pc.delivery_commission_rate, 10)
           ELSE 0 END
         + CASE WHEN LOWER(u.role) = 'washer'
           THEN COALESCE(washer_production.total_refilled_gallons, 0) * COALESCE(pc.washer_production_bonus_rate, 2)
           ELSE 0 END AS total_pay
     FROM users u
     LEFT JOIN payroll_config pc ON pc.staff_id = u.id
     LEFT JOIN attendance ON attendance.staff_id = u.id
     LEFT JOIN deliveries ON deliveries.staff_id = u.id
     LEFT JOIN washer_production ON washer_production.staff_id = u.id
     WHERE LOWER(u.role) IN ('admin', 'rider', 'washer') AND u.is_active = TRUE
     ORDER BY u.full_name`, queryParams
  );
  const { rows: dailyRows } = await pool.query(
    `SELECT o.rider_id AS staff_id,
       TO_CHAR((COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Asia/Manila')::date, 'YYYY-MM-DD') AS date,
       COUNT(o.id)::int AS completed_orders,
       COALESCE(SUM(o.quantity * p.volume_in_gallons), 0) AS gallons
     FROM orders o JOIN products p ON p.id = o.product_id
     WHERE o.status IN ('Delivered', 'Completed') AND o.fulfillment_type = 'Home delivery'
       AND COALESCE(o.delivered_at, o.created_at) ${deliveryPeriodFilter}
     GROUP BY o.rider_id, (COALESCE(o.delivered_at, o.created_at) AT TIME ZONE 'Asia/Manila')::date
     ORDER BY date DESC`, queryParams
  );
  const dailyByStaff = new Map();
  for (const row of dailyRows) {
    const breakdown = dailyByStaff.get(Number(row.staff_id)) || [];
    const gallons = Number(row.gallons) || 0;
    const staff = rows.find(item => Number(item.staff_id) === Number(row.staff_id));
    breakdown.push({
      date: row.date,
      completed_orders: Number(row.completed_orders),
      gallons,
      commission: gallons * Number(staff?.delivery_commission_rate || 0)
    });
    dailyByStaff.set(Number(row.staff_id), breakdown);
  }
  const { rows: productionRows } = await pool.query(
    `SELECT tl.performed_by_user_id AS staff_id,
       TO_CHAR((tl.created_at AT TIME ZONE 'Asia/Manila')::date, 'YYYY-MM-DD') AS date,
       COUNT(DISTINCT o.id)::int AS completed_orders,
       COALESCE(SUM(tl.gallons), 0) AS gallons
     FROM tank_logs tl JOIN orders o ON o.id = tl.order_id
     WHERE tl.event_type = 'production' AND tl.performed_by_user_id IS NOT NULL
       AND o.status IN ('Ready', 'Completed', 'Delivered')
       AND tl.created_at ${deliveryPeriodFilter}
     GROUP BY tl.performed_by_user_id, (tl.created_at AT TIME ZONE 'Asia/Manila')::date
     ORDER BY date DESC`, queryParams
  );
  const productionByStaff = new Map();
  for (const row of productionRows) {
    const breakdown = productionByStaff.get(Number(row.staff_id)) || [];
    const gallons = Number(row.gallons) || 0;
    const staff = rows.find(item => Number(item.staff_id) === Number(row.staff_id));
    breakdown.push({
      date: row.date,
      completed_orders: Number(row.completed_orders),
      gallons,
      commission: gallons * Number(staff?.washer_production_bonus_rate || 0)
    });
    productionByStaff.set(Number(row.staff_id), breakdown);
  }
  return ok(res, rows.map(row => ({
    ...row,
    daily_breakdown: dailyByStaff.get(Number(row.staff_id)) || [],
    production_breakdown: productionByStaff.get(Number(row.staff_id)) || []
  })), "Payroll loaded.");
}

export async function riderSummary(req, res) {
  const riderId = Number(req.user.id);
  if (usesJsonStore()) {
    const summary = await readJsonStore(data => {
      const riderOrders = (data.orders || []).filter(o =>
        Number(o.rider_id) === riderId &&
        (o.status === "Delivered" || o.status === "Completed") &&
        o.fulfillment_type === "Home delivery"
      );
      const now = new Date();
      const todayStr = now.toISOString().slice(0, 10);
      const weekStart = new Date(Date.now() - 7 * 86400000).toISOString();

      let todayGallons = 0;
      let todayOrders = 0;
      let weekGallons = 0;
      let weekOrders = 0;
      const dailyMap = {};

      riderOrders.forEach(o => {
        const qty = Number(o.quantity) || 0;
        const dStr = o.created_at ? o.created_at.slice(0, 10) : "";
        if (dStr === todayStr) {
          todayGallons += qty;
          todayOrders += 1;
        }
        if (o.created_at >= weekStart) {
          weekGallons += qty;
          weekOrders += 1;
        }
        if (dStr) {
          if (!dailyMap[dStr]) dailyMap[dStr] = { date: dStr, orders: 0, gallons: 0, commission: 0 };
          dailyMap[dStr].orders += 1;
          dailyMap[dStr].gallons += qty;
          dailyMap[dStr].commission = dailyMap[dStr].gallons * 10;
        }
      });

      const totalDeliveredGallons = riderOrders.reduce((sum, o) => sum + (Number(o.quantity) || 0), 0);
      const dailyBreakdown = Object.values(dailyMap).sort((a, b) =>
        String(b.date || b.created_at || b.id || "").localeCompare(String(a.date || a.created_at || a.id || ""))
      );

      return {
        today: {
          orders: todayOrders,
          gallons: todayGallons,
          commission: todayGallons * 10
        },
        week: {
          orders: weekOrders,
          gallons: weekGallons,
          commission: weekGallons * 10
        },
        total_delivered_gallons: totalDeliveredGallons,
        total_commission: totalDeliveredGallons * 10,
        daily_breakdown: dailyBreakdown
      };
    });
    return ok(res, summary, "Rider summary loaded.");
  }

  const { rows: metrics } = await pool.query(
    `SELECT
       COUNT(o.id) FILTER (WHERE o.created_at::date = CURRENT_DATE) AS today_orders,
       COALESCE(SUM(o.quantity) FILTER (WHERE o.created_at::date = CURRENT_DATE), 0)::int AS today_gallons,
       COUNT(o.id) FILTER (WHERE o.created_at >= NOW() - INTERVAL '7 days') AS week_orders,
       COALESCE(SUM(o.quantity) FILTER (WHERE o.created_at >= NOW() - INTERVAL '7 days'), 0)::int AS week_gallons,
       COUNT(o.id)::int AS total_orders,
       COALESCE(SUM(o.quantity), 0)::int AS total_gallons
     FROM orders o
     WHERE o.rider_id = $1 AND o.status IN ('Delivered', 'Completed') AND o.fulfillment_type = 'Home delivery'`,
    [riderId]
  );
  const m = metrics[0] || {};
  const { rows: dailyRows } = await pool.query(
    `SELECT o.created_at::date::text AS date,
       COUNT(o.id)::int AS orders,
       COALESCE(SUM(o.quantity), 0)::int AS gallons,
       (COALESCE(SUM(o.quantity), 0) * 10)::int AS commission
     FROM orders o
     WHERE o.rider_id = $1 AND o.status IN ('Delivered', 'Completed') AND o.fulfillment_type = 'Home delivery'
     GROUP BY o.created_at::date
     ORDER BY o.created_at::date DESC`,
    [riderId]
  );
  return ok(res, {
    today: {
      orders: Number(m.today_orders || 0),
      gallons: Number(m.today_gallons || 0),
      commission: Number(m.today_gallons || 0) * 10
    },
    week: {
      orders: Number(m.week_orders || 0),
      gallons: Number(m.week_gallons || 0),
      commission: Number(m.week_gallons || 0) * 10
    },
    total_delivered_gallons: Number(m.total_gallons || 0),
    total_commission: Number(m.total_gallons || 0) * 10,
    daily_breakdown: dailyRows
  }, "Rider summary loaded.");
}

export async function updatePayrollConfig(req, res) {
  requireFields(req.body, ["staff_id", "daily_wage", "delivery_commission_rate"]);
  const dailyWage = Number(req.body.daily_wage);
  const commission = Number(req.body.delivery_commission_rate);
  const hasWasherBonus = Object.prototype.hasOwnProperty.call(req.body, "washer_production_bonus_rate");
  const washerBonus = hasWasherBonus ? Number(req.body.washer_production_bonus_rate) : null;
  const hasDaysOverride = Object.prototype.hasOwnProperty.call(req.body, "days_worked");
  const daysWorkedOverride = !hasDaysOverride || req.body.days_worked === null || req.body.days_worked === ""
    ? null : Number(req.body.days_worked);
  if (![dailyWage, commission].every(Number.isFinite) || dailyWage < 0 || commission < 0 ||
      (hasWasherBonus && (!Number.isFinite(washerBonus) || washerBonus < 0)) ||
      (daysWorkedOverride !== null && (!Number.isInteger(daysWorkedOverride) || daysWorkedOverride < 0))) {
    throw new ApiError(422, "Payroll rates and wages must be non-negative numbers, and days_worked must be a non-negative whole number or null.");
  }
  if (usesJsonStore()) {
    const updated = await updateJsonStore(data => {
      const user = (data.users || []).find(u => Number(u.id) === Number(req.body.staff_id));
      if (!user || !isStaffRole(user.role)) throw new ApiError(404, "Staff member not found.");
      if (!Array.isArray(data.payroll_config)) data.payroll_config = [];
      let entry = data.payroll_config.find(c => Number(c.staff_id) === Number(user.id));
      if (!entry) {
        entry = {
          staff_id: user.id,
          daily_wage: dailyWage,
          delivery_commission_rate: commission,
          washer_production_bonus_rate: hasWasherBonus ? washerBonus : 2,
          days_worked: daysWorkedOverride ?? 0,
          days_worked_override: hasDaysOverride ? daysWorkedOverride : null,
          updated_at: new Date().toISOString()
        };
        data.payroll_config.push(entry);
      } else {
        entry.daily_wage = dailyWage;
        entry.delivery_commission_rate = commission;
        if (hasWasherBonus) entry.washer_production_bonus_rate = washerBonus;
        if (hasDaysOverride) {
          entry.days_worked_override = daysWorkedOverride;
          if (daysWorkedOverride !== null) entry.days_worked = daysWorkedOverride;
        }
        entry.updated_at = new Date().toISOString();
      }
      return entry;
    });
    return ok(res, updated, "Payroll configuration updated.");
  }
  const { rows } = await pool.query(
    `INSERT INTO payroll_config (staff_id, daily_wage, delivery_commission_rate, days_worked, days_worked_override, washer_production_bonus_rate)
     SELECT id, $2, $3, COALESCE($4, 0), CASE WHEN $5 THEN $4 ELSE NULL END, COALESCE($6, 2)
     FROM users WHERE id = $1 AND LOWER(role) IN ('rider', 'washer', 'admin')
     ON CONFLICT (staff_id) DO UPDATE SET daily_wage = EXCLUDED.daily_wage,
       delivery_commission_rate = EXCLUDED.delivery_commission_rate,
       days_worked = CASE WHEN $5 THEN COALESCE($4, 0) ELSE payroll_config.days_worked END,
       days_worked_override = CASE WHEN $5 THEN $4 ELSE payroll_config.days_worked_override END,
       washer_production_bonus_rate = CASE WHEN $7 THEN $6 ELSE payroll_config.washer_production_bonus_rate END,
       updated_at = NOW()
     RETURNING *`, [req.body.staff_id, dailyWage, commission, daysWorkedOverride, hasDaysOverride, washerBonus, hasWasherBonus]
  );
  if (!rows[0]) throw new ApiError(404, "Staff member not found.");
  return ok(res, rows[0], "Payroll configuration updated.");
}

export async function listUsers(req, res) {
  const scope = String(req.query.scope || '').trim().toLowerCase();
  const role = String(req.query.role || '').trim().toLowerCase();
  if (usesJsonStore()) {
    const users = await readJsonStore(data => data.users
      .filter(u => {
        if (scope === 'staff') return isStaffRole(u.role);
        if (role) return String(u.role || '').toLowerCase() === role;
        return true;
      })
      .map(({ password_hash, ...user }) => user)
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      ));
    return ok(res, users, "Users loaded.");
  }
  let query = "SELECT id, full_name, email, phone, role, address, photo_url, is_active, created_at FROM users";
  const conditions = [];
  const params = [];
  if (scope === 'staff') {
    conditions.push("LOWER(role) IN ('rider', 'washer', 'admin', 'staff') AND LOWER(role) != 'customer'");
  } else if (role) {
    params.push(role);
    conditions.push(`LOWER(role) = ${params.length}`);
  }
  if (conditions.length) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }
  query += " ORDER BY created_at DESC";
  const { rows } = await pool.query(query, params);
  return ok(res, rows, "Users loaded.");
}

function buildCustomerDirectory(users, addresses, orders, borrowedContainers) {
  const registered = users
    .filter(user => String(user.role || "").toLowerCase() === "customer")
    .map(user => ({
      id: user.id,
      name: user.full_name || user.name || "",
      email: user.email || "",
      phone: user.phone || "",
      address: user.address || "",
      addresses: [],
      borrowedContainers: []
    }));
  const accountsById = new Map(registered.map(customer => [String(customer.id), customer]));
  const accountsByPhone = new Map(registered
    .filter(customer => normalizePhone(customer.phone))
    .map(customer => [normalizePhone(customer.phone), customer]));
  const walkIns = [];
  const walkInsByPhone = new Map();
  const walkInsByName = new Map();
  let guestNumber = 0;

  const addAddress = (customer, address, label = "Saved address") => {
    const lineAddress = String(address?.line_address || address?.address || "").trim();
    if (!lineAddress || customer.addresses.some(saved => saved.line_address.toLowerCase() === lineAddress.toLowerCase())) return;
    customer.addresses.push({
      id: address.id ?? null,
      label: address.label || label,
      line_address: lineAddress,
      phone_number: address.phone_number || customer.phone || "",
      is_default: Boolean(address.is_default)
    });
  };
  const registeredFor = (record = {}) =>
    accountsById.get(String(record.customer_id)) ||
    (normalizePhone(record.customer_phone) ? accountsByPhone.get(normalizePhone(record.customer_phone)) : null);
  const walkInFor = (record = {}) => {
    const phone = normalizePhone(record.customer_phone);
    const name = String(record.customer_name || "").trim();
    if (!phone && !name) return null;
    let customer = phone ? walkInsByPhone.get(phone) : null;
    if (!customer && name) {
      const sameName = walkInsByName.get(name.toLowerCase());
      if (sameName && (!sameName.phone || !phone || normalizePhone(sameName.phone) === phone)) customer = sameName;
    }
    if (!customer) {
      customer = {
        id: `walkin-${++guestNumber}`,
        name,
        email: "",
        phone: record.customer_phone || "",
        address: "",
        addresses: [],
        borrowedContainers: []
      };
      walkIns.push(customer);
    }
    if (phone) walkInsByPhone.set(phone, customer);
    if (name && !walkInsByName.has(name.toLowerCase())) walkInsByName.set(name.toLowerCase(), customer);
    if (!customer.phone && record.customer_phone) customer.phone = record.customer_phone;
    if (!customer.name && name) customer.name = name;
    return customer;
  };

  for (const address of addresses) {
    const customer = accountsById.get(String(address.user_id));
    if (customer) addAddress(customer, address);
  }
  for (const customer of registered) addAddress(customer, { address: customer.address }, "Profile address");

  for (const order of orders.slice().sort((left, right) =>
    String(right.created_at || "").localeCompare(String(left.created_at || ""))
  )) {
    const registeredCustomer = registeredFor(order);
    const customer = registeredCustomer || walkInFor(order);
    if (!customer) continue;
    if (order.delivery_address) {
      if (!customer.address) customer.address = order.delivery_address;
      addAddress(customer, { address: order.delivery_address }, "Past delivery");
    }
  }

  for (const borrowed of borrowedContainers) {
    const remaining = Math.max(0, Number(borrowed.quantity) - Number(borrowed.returned_quantity ?? (borrowed.is_returned ? borrowed.quantity : 0)));
    if (!remaining) continue;
    const customer = registeredFor(borrowed) ||
      (String(borrowed.source || "Walk-in").toLowerCase() === "walk-in" ? walkInFor(borrowed) : null);
    if (!customer) continue;
    customer.borrowedContainers.push({
      container_size: borrowed.container_size,
      quantity: remaining
    });
  }

  return [...registered, ...walkIns].sort((left, right) =>
    String(left.name).localeCompare(String(right.name))
  );
}

export async function customerDirectory(_req, res) {
  if (usesJsonStore()) {
    const customers = await readJsonStore(data => buildCustomerDirectory(
      data.users || [],
      data.addresses || [],
      (data.orders || []).filter(order => String(order.order_type || "").toLowerCase() === "walk-in"),
      data.borrowed_containers || []
    ));
    return ok(res, customers, "Customer directory loaded.");
  }

  const { rows: users } = await pool.query(
    "SELECT id, full_name, email, phone, address, role FROM users WHERE LOWER(role) = 'customer' ORDER BY full_name"
  );
  const userIds = users.map(user => user.id);
  const [addressResult, orderResult, borrowedResult] = await Promise.all([
    userIds.length
      ? pool.query(
        "SELECT id, user_id, label, line_address, phone_number, is_default FROM addresses WHERE user_id = ANY($1::bigint[]) ORDER BY is_default DESC, created_at",
        [userIds]
      )
      : Promise.resolve({ rows: [] }),
    pool.query(
      "SELECT id, customer_id, customer_name, customer_phone, delivery_address, created_at FROM orders WHERE LOWER(order_type) = 'walk-in' ORDER BY created_at DESC"
    ),
    pool.query(
      "SELECT customer_id, customer_name, customer_phone, container_size, quantity, returned_quantity, is_returned, source FROM borrowed_containers WHERE is_returned = FALSE AND returned_quantity < quantity"
    )
  ]);
  return ok(res, buildCustomerDirectory(users, addressResult.rows, orderResult.rows, borrowedResult.rows), "Customer directory loaded.");
}

export async function createStaff(req, res) {
  requireFields(req.body, ["full_name", "email", "phone", "password", "role"]);
  const roleLower = String(req.body.role || '').trim().toLowerCase();
  if (!ALLOWED_STAFF_ROLES.includes(roleLower) || roleLower === 'customer') {
    throw new ApiError(422, "Staff role must be admin, rider, washer, or staff.");
  }
  if (String(req.body.password).length < 8) throw new ApiError(422, "Password must be at least 8 characters.");
  const passwordHash = await bcrypt.hash(req.body.password, 12);
  if (usesJsonStore()) {
    const created = await updateJsonStore(data => {
      const email = req.body.email.trim().toLowerCase();
      if (data.users.some(user => user.email.toLowerCase() === email || user.phone === req.body.phone)) throw new ApiError(409, "An account with this email or phone already exists.");
      const user = {
        id: data.counters.user++, full_name: req.body.full_name.trim(), email, phone: req.body.phone,
        password_hash: passwordHash, role: req.body.role, address: req.body.address || null,
        photo_url: null, is_active: true, created_at: new Date().toISOString(), updated_at: new Date().toISOString()
      };
      data.users.push(user);
      return user;
    });
    const { password_hash, ...publicUser } = created;
    return ok(res, publicUser, "Staff account created.", 201);
  }
  const { rows } = await pool.query(
    `INSERT INTO users (full_name, email, phone, password_hash, role, address)
     VALUES ($1, lower($2), $3, $4, $5, $6)
     RETURNING id, full_name, email, phone, role, address, photo_url, is_active, created_at`,
    [req.body.full_name, req.body.email.trim(), req.body.phone, passwordHash, req.body.role, req.body.address || null]
  );
  return ok(res, rows[0], "Staff account created.", 201);
}

export async function toggleUserStatus(req, res) {
  if (String(req.user.id) === String(req.params.id)) throw new ApiError(409, "You cannot deactivate your own account.");
  if (usesJsonStore()) {
    const user = await updateJsonStore(data => {
      const current = data.users.find(item => item.id === Number(req.params.id));
      if (!current) return null;
      current.is_active = !current.is_active;
      current.updated_at = new Date().toISOString();
      const { password_hash, ...publicUser } = current;
      return publicUser;
    });
    if (!user) throw new ApiError(404, "User not found.");
    return ok(res, user, "User status updated.");
  }
  const { rows } = await pool.query(
    "UPDATE users SET is_active = NOT is_active, updated_at = NOW() WHERE id = $1 RETURNING id, full_name, email, role, is_active", [req.params.id]
  );
  if (!rows[0]) throw new ApiError(404, "User not found.");
  return ok(res, rows[0], "User status updated.");
}

function labTestNextDueDate(testDate) {
  const date = new Date(`${testDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 30);
  return date.toISOString().slice(0, 10);
}

export async function listLabTests(_req, res) {
  const tests = usesJsonStore()
    ? await readJsonStore(data => data.lab_tests
      .slice()
      .sort((left, right) => String(right.test_date).localeCompare(String(left.test_date)) || Number(right.id) - Number(left.id)))
    : (await pool.query("SELECT * FROM lab_tests ORDER BY test_date DESC, created_at DESC, id DESC")).rows;
  return ok(res, tests, "Laboratory tests loaded.");
}

export async function createLabTest(req, res) {
  requireFields(req.body, ["test_date"]);
  const testDate = String(req.body.test_date).trim();
  const parsedDate = new Date(`${testDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(testDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== testDate) {
    throw new ApiError(422, "Enter a valid laboratory test date.");
  }
  const result = String(req.body.result || "Passed").trim();
  if (!["Passed", "Failed"].includes(result)) throw new ApiError(422, "Choose Passed or Failed for the test result.");
  const cost = req.body.cost === undefined || req.body.cost === "" ? 0 : Number(req.body.cost);
  const labReference = String(req.body.lab_reference || "").trim();
  const notes = String(req.body.notes || "").trim();
  if (!Number.isFinite(cost) || cost < 0 || labReference.length > 200 || notes.length > 2000) {
    throw new ApiError(422, "Enter a valid cost, lab reference, and notes.");
  }
  const dueDate = labTestNextDueDate(testDate);
  const created = usesJsonStore()
    ? await updateJsonStore(data => {
      const test = {
        id: data.counters.lab_test++,
        test_date: testDate,
        next_due_date: dueDate,
        cost,
        status: "Completed",
        result,
        lab_reference: labReference || null,
        notes: notes || null,
        created_at: new Date().toISOString()
      };
      data.lab_tests.push(test);
      if (cost > 0) data.expenses.push({
        id: Date.now(),
        category: "Lab tests",
        description: labReference ? `Water quality laboratory test (${labReference})` : "Water quality laboratory test",
        amount: cost,
        date_incurred: testDate,
        logged_by_admin_id: Number(req.user.id),
        created_at: test.created_at
      });
      return test;
    })
    : await withTransaction(async client => {
      const { rows } = await client.query(
        `INSERT INTO lab_tests (test_date, next_due_date, cost, status, result, lab_reference, notes)
         VALUES ($1, $2, $3, 'Completed', $4, $5, $6) RETURNING *`,
        [testDate, dueDate, cost, result, labReference || null, notes || null]
      );
      if (cost > 0) {
        await client.query(
          `INSERT INTO expenses (category, description, amount, date_incurred, logged_by_admin_id)
           VALUES ('Lab tests', $1, $2, $3, $4)`,
          [labReference ? `Water quality laboratory test (${labReference})` : "Water quality laboratory test", cost, testDate, req.user.id]
        );
      }
      return rows[0];
    });
  return ok(res, created, "Laboratory test recorded.", 201);
}

export async function adminOrders(_req, res) {
  if (usesJsonStore()) {
    const orders = await readJsonStore(data => data.orders
      .slice().sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      )
      .map(order => ({
        ...order,
        product_name: data.products.find(product => product.id === order.product_id)?.name,
        container_type: data.products.find(product => product.id === order.product_id)?.container_type || null,
        rider_name: data.users.find(user => user.id === order.rider_id)?.full_name || null,
        customer_phone: data.users.find(user => user.id === order.customer_id)?.phone || null
      })));
    return ok(res, orders, "Orders loaded.");
  }
  const { rows } = await pool.query(
    `SELECT o.*, o.damage_report AS "damageReport", p.name AS product_name, p.container_type, r.full_name AS rider_name, c.phone AS customer_phone
     FROM orders o JOIN products p ON p.id = o.product_id
     LEFT JOIN users r ON r.id = o.rider_id LEFT JOIN users c ON c.id = o.customer_id
     ORDER BY o.created_at DESC`
  );
  return ok(res, rows, "Orders loaded.");
}