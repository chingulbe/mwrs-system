import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { leastLoadedActiveRider } from "../services/orderAssignment.js";
import { notifyRole, notifyUsers } from "../services/notifications.js";
import { getStationOpen } from "./stationController.js";
import { ApiError, createOrderCode, ok, positiveNumber, requireFields } from "../utils/api.js";

const STATION_CLOSED_ORDER_MESSAGE = "Mangao's Water Refilling Station is currently closed and not accepting orders right now.";

export async function customerOrders(req, res) {
  if (usesJsonStore()) {
    const orders = await readJsonStore(data => data.orders
      .filter(order => order.customer_id === Number(req.user.id))
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      )
      .map(order => {
        const review = data.ratings.find(r => r.order_id === order.id);
        const hasValidReview = Boolean(review && Number(review.rating) > 0 && review.comment && String(review.comment).trim().length > 0);
        return {
          ...order,
          product_name: data.products.find(product => product.id === order.product_id)?.name || "Water product",
          container_type: data.products.find(product => product.id === order.product_id)?.container_type || null,
          rating: hasValidReview ? Number(review.rating) : null,
          review_comment: hasValidReview ? String(review.comment).trim() : null,
          has_reviewed: hasValidReview
        };
      }));
    return ok(res, orders, "Orders loaded.");
  }
  const { rows } = await pool.query(
    `SELECT o.*, o.damage_report AS "damageReport", p.name AS product_name, p.container_type,
            CASE WHEN r.rating > 0 AND r.comment IS NOT NULL AND TRIM(r.comment) <> '' THEN r.rating ELSE NULL END AS review_rating,
            CASE WHEN r.rating > 0 AND r.comment IS NOT NULL AND TRIM(r.comment) <> '' THEN r.comment ELSE NULL END AS review_comment,
            CASE WHEN r.rating > 0 AND r.comment IS NOT NULL AND TRIM(r.comment) <> '' THEN TRUE ELSE FALSE END AS has_reviewed
     FROM orders o JOIN products p ON p.id = o.product_id
     LEFT JOIN ratings r ON r.order_id = o.id
     WHERE o.customer_id = $1 ORDER BY o.created_at DESC`, [req.user.id]
  );
  return ok(res, rows, "Orders loaded.");
}

export async function placeOrder(req, res) {
  if (!(await getStationOpen())) throw new ApiError(403, STATION_CLOSED_ORDER_MESSAGE);
  requireFields(req.body, ["product_id", "quantity", "fulfillment_type"]);
  const quantity = positiveNumber(req.body.quantity, "quantity");
  if (!Number.isInteger(quantity)) throw new ApiError(422, "quantity must be a whole number.");
  const rawMode = String(req.body.containerMode ?? req.body.container_mode ?? req.body.container_option ?? "").trim().toLowerCase();
  const containerMode = rawMode === "borrow" || rawMode === "borrow container" ? "borrow"
    : rawMode === "own" || rawMode === "own container" || rawMode === "own gallon" ? "own"
      : null;
  if (!containerMode || !["Store pickup", "Home delivery"].includes(req.body.fulfillment_type)) {
    throw new ApiError(422, "Invalid container option or fulfillment type.");
  }
  const containerOption = containerMode === "borrow" ? "Borrow" : "Own Gallon";

  const result = usesJsonStore() ? await updateJsonStore(data => {
    const product = data.products.find(item => item.id === Number(req.body.product_id) && item.is_active);
    if (!product) throw new ApiError(404, "Product not found.");
    const deliveryAddress = req.body.fulfillment_type === "Home delivery" ? req.body.delivery_address : null;
    if (req.body.fulfillment_type === "Home delivery" && !deliveryAddress) throw new ApiError(422, "A delivery address is required.");
    const activeRiders = data.users.filter(user => user.role === "rider" && user.is_active)
      .map(user => ({ user, load: data.orders.filter(order => order.rider_id === user.id && order.status !== "Delivered").length }))
      .sort((left, right) => left.load - right.load || left.user.id - right.user.id);
    const isDelivery = req.body.fulfillment_type === "Home delivery";
    const unitPrice = isDelivery ? Number(product.delivery_price) : Number(product.pickup_price);
    const subtotal = quantity * unitPrice;
    const total = subtotal;
    const paymentMethod = "Cash on Delivery";
    const paymentStatus = false;
    const paymentRef = null;
    const lat = req.body.latitude !== undefined && req.body.latitude !== null && req.body.latitude !== "" ? Number(req.body.latitude) : null;
    const lng = req.body.longitude !== undefined && req.body.longitude !== null && req.body.longitude !== "" ? Number(req.body.longitude) : null;
    const mapUrl = lat !== null && lng !== null ? `https://www.google.com/maps?q=${lat},${lng}` : (req.body.map_url || null);
    const order = {
      id: data.counters.order++, order_code: createOrderCode("MW"), customer_id: Number(req.user.id),
      customer_name: req.user.full_name, order_type: "Online", container_option: containerOption,
      container_mode: containerMode, container_stock_deducted: false,
      product_id: product.id, quantity, delivery_address: deliveryAddress,
      latitude: lat, longitude: lng, map_url: mapUrl,
      total_amount: total,
      payment_method: paymentMethod,
      payment_status: paymentStatus,
      payment_ref: paymentRef,
      fulfillment_type: req.body.fulfillment_type,
      rider_id: isDelivery ? activeRiders[0]?.user.id || null : null,
      rating: null, status: "Pending", created_at: new Date().toISOString()
    };
    data.orders.push(order);
    if (containerMode === "borrow") {
      data.borrowed_containers.push({
        id: data.counters.borrowed++, customer_id: Number(req.user.id), order_id: order.id,
        customer_name: req.user.full_name, customer_phone: req.user.phone,
        container_size: product.container_type, quantity, date_borrowed: order.created_at,
        returned_quantity: 0, is_returned: false, date_returned: null, source: "Online Order"
      });
    }
    return { ...order, product_name: product.name };
  }) : await withTransaction(async client => {
    const product = await client.query("SELECT * FROM products WHERE id = $1 AND is_active = TRUE", [req.body.product_id]);
    if (!product.rows[0]) throw new ApiError(404, "Product not found.");
    const deliveryAddress = req.body.fulfillment_type === "Home delivery" ? req.body.delivery_address : null;
    if (req.body.fulfillment_type === "Home delivery" && !deliveryAddress) throw new ApiError(422, "A delivery address is required.");
    const isDelivery = req.body.fulfillment_type === "Home delivery";
    const unitPrice = isDelivery ? Number(product.rows[0].delivery_price) : Number(product.rows[0].pickup_price);
    const subtotal = quantity * unitPrice;
    const total = subtotal;
    const paymentMethod = "Cash on Delivery";
    const paymentStatus = false;
    const paymentRef = null;
    const code = createOrderCode("MW");
    const riderId = isDelivery ? await leastLoadedActiveRider(client) : null;
    const { rows } = await client.query(
      `INSERT INTO orders (order_code, customer_id, customer_name, order_type, container_option, container_mode,
       product_id, quantity, delivery_address, total_amount, fulfillment_type, rider_id, status,
       payment_method, payment_status, payment_ref)
       VALUES ($1, $2, $3, 'Online', $4, $5, $6, $7, $8, $9, $10, $11, 'Pending', $12, $13, $14) RETURNING *`,
      [code, req.user.id, req.user.full_name, containerOption, containerMode, product.rows[0].id, quantity,
        deliveryAddress, total, req.body.fulfillment_type, riderId, paymentMethod, paymentStatus, paymentRef]
    );
    if (containerMode === "borrow") {
      await client.query(
        `INSERT INTO borrowed_containers (customer_id, order_id, customer_name, customer_phone, container_size, quantity, source)
         VALUES ($1, $2, $3, $4, $5, $6, 'Online Order')`,
        [req.user.id, rows[0].id, req.user.full_name, req.user.phone, product.rows[0].container_type, quantity]
      );
    }
    return { ...rows[0], product_name: product.rows[0].name };
  });
  await Promise.all([
    notifyRole("admin", { title: "New customer order", message: `${result.customer_name} placed ${result.order_code} for ${result.quantity} ${result.product_name}.`, type: "new_order", orderId: result.id }),
    notifyRole("washer", { title: "New refill batch", message: `${result.customer_name}'s ${result.quantity} ${result.product_name} is ready for washing and refill.`, type: "refill_queue", orderId: result.id }),
    result.rider_id ? notifyUsers([result.rider_id], { title: "Delivery assigned", message: `Order ${result.order_code} is assigned to you. Destination: ${result.delivery_address || "Store pickup"}.`, type: "delivery_assigned", orderId: result.id }) : Promise.resolve()
  ]);
  return ok(res, result, "Order placed.", 201);
}

export async function rateOrder(req, res) {
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ApiError(422, "Rating must be an integer from 1 to 5.");
  if (usesJsonStore()) {
    const rated = await updateJsonStore(data => {
      const order = data.orders.find(item => item.id === Number(req.params.id) && item.customer_id === Number(req.user.id) && item.status === "Delivered");
      if (!order) return null;
      order.rating = rating;
      return { id: order.id, rating: order.rating };
    });
    if (!rated) throw new ApiError(404, "Delivered order not found.");
    return ok(res, rated, "Order rated.");
  }
  const { rows } = await pool.query(
    `UPDATE orders SET rating = $1 WHERE id = $2 AND customer_id = $3 AND status = 'Delivered' RETURNING id, rating`,
    [rating, req.params.id, req.user.id]
  );
  if (!rows[0]) throw new ApiError(404, "Delivered order not found.");
  return ok(res, rows[0], "Order rated.");
}

export async function customerAddresses(req, res) {
  if (usesJsonStore()) {
    const addresses = await readJsonStore(data => data.addresses.filter(address => address.user_id === Number(req.user.id))
      .sort((left, right) => Number(right.is_default) - Number(left.is_default)));
    return ok(res, addresses, "Addresses loaded.");
  }
  const { rows } = await pool.query("SELECT * FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at", [req.user.id]);
  return ok(res, rows, "Addresses loaded.");
}

export async function addAddress(req, res) {
  requireFields(req.body, ["label", "line_address", "phone_number"]);
  if (!["Home", "Office"].includes(req.body.label)) throw new ApiError(422, "Address label must be Home or Office.");
  const lat = req.body.latitude !== undefined && req.body.latitude !== null && req.body.latitude !== "" ? Number(req.body.latitude) : null;
  const lng = req.body.longitude !== undefined && req.body.longitude !== null && req.body.longitude !== "" ? Number(req.body.longitude) : null;
  const mapUrl = lat !== null && lng !== null ? `https://www.google.com/maps?q=${lat},${lng}` : (req.body.map_url || null);

  const created = usesJsonStore() ? await updateJsonStore(data => {
    if (req.body.is_default) data.addresses.filter(address => address.user_id === Number(req.user.id)).forEach(address => { address.is_default = false; });
    const address = {
      id: data.counters.address++, user_id: Number(req.user.id), label: req.body.label,
      line_address: req.body.line_address, phone_number: req.body.phone_number,
      is_default: Boolean(req.body.is_default),
      latitude: lat,
      longitude: lng,
      map_url: mapUrl,
      created_at: new Date().toISOString()
    };
    data.addresses.push(address);
    return address;
  }) : await withTransaction(async client => {
    if (req.body.is_default) await client.query("UPDATE addresses SET is_default = FALSE WHERE user_id = $1", [req.user.id]);
    const { rows } = await client.query(
      `INSERT INTO addresses (user_id, label, line_address, phone_number, is_default, latitude, longitude, map_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [req.user.id, req.body.label, req.body.line_address, req.body.phone_number, Boolean(req.body.is_default), lat, lng, mapUrl]
    ).catch(async () => {
      const r = await client.query(
        `INSERT INTO addresses (user_id, label, line_address, phone_number, is_default)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [req.user.id, req.body.label, req.body.line_address, req.body.phone_number, Boolean(req.body.is_default)]
      );
      return { rows: [{ ...r.rows[0], latitude: lat, longitude: lng, map_url: mapUrl }] };
    });
    return rows[0];
  });
  return ok(res, created, "Address added.", 201);
}

export async function updateAddress(req, res) {
  const allowed = ["label", "line_address", "phone_number", "is_default", "latitude", "longitude", "map_url"];
  const fields = allowed.filter(field => Object.hasOwn(req.body, field));
  if (!fields.length) throw new ApiError(422, "Provide address fields to update.");
  if (req.body.label && !["Home", "Office"].includes(req.body.label)) throw new ApiError(422, "Address label must be Home or Office.");

  const lat = req.body.latitude !== undefined && req.body.latitude !== null && req.body.latitude !== "" ? Number(req.body.latitude) : (req.body.latitude === null ? null : undefined);
  const lng = req.body.longitude !== undefined && req.body.longitude !== null && req.body.longitude !== "" ? Number(req.body.longitude) : (req.body.longitude === null ? null : undefined);
  const mapUrl = lat !== undefined && lng !== undefined ? (lat !== null && lng !== null ? `https://www.google.com/maps?q=${lat},${lng}` : null) : req.body.map_url;

  const updated = usesJsonStore() ? await updateJsonStore(data => {
    if (req.body.is_default) data.addresses.filter(address => address.user_id === Number(req.user.id)).forEach(address => { address.is_default = false; });
    const address = data.addresses.find(item => item.id === Number(req.params.id) && item.user_id === Number(req.user.id));
    if (!address) return null;
    for (const field of fields) address[field] = req.body[field];
    if (lat !== undefined) address.latitude = lat;
    if (lng !== undefined) address.longitude = lng;
    if (mapUrl !== undefined) address.map_url = mapUrl;
    return address;
  }) : await withTransaction(async client => {
    if (req.body.is_default) await client.query("UPDATE addresses SET is_default = FALSE WHERE user_id = $1", [req.user.id]);
    const values = fields.map(field => req.body[field]);
    const assignments = fields.map((field, index) => `${field} = $${index + 1}`).join(", ");
    values.push(req.params.id, req.user.id);
    const { rows } = await client.query(
      `UPDATE addresses SET ${assignments} WHERE id = $${values.length - 1} AND user_id = $${values.length} RETURNING *`, values
    ).catch(async () => {
      const safeFields = fields.filter(f => !["latitude", "longitude", "map_url"].includes(f));
      const safeValues = safeFields.map(f => req.body[f]);
      const safeAssignments = safeFields.map((f, i) => `${f} = $${i + 1}`).join(", ");
      safeValues.push(req.params.id, req.user.id);
      const r = await client.query(
        `UPDATE addresses SET ${safeAssignments} WHERE id = $${safeValues.length - 1} AND user_id = $${safeValues.length} RETURNING *`, safeValues
      );
      return { rows: [{ ...r.rows[0], latitude: lat, longitude: lng, map_url: mapUrl }] };
    });
    return rows[0];
  });
  if (!updated) throw new ApiError(404, "Address not found.");
  return ok(res, updated, "Address updated.");
}