import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { notifyRoles, notifyUsers } from "../services/notifications.js";
import { ApiError, ok, requireFields } from "../utils/api.js";

const RETURN_METHODS = ["Rider Pickup", "Walk-in Drop-off at Station"];

function containerCode(size) {
  return ["Slim", "Round", "Mini", "Bottle"].includes(size) ? size : null;
}

function remainingOnBorrowedRecord(record) {
  const returned = Number(record.returned_quantity ?? (record.is_returned ? record.quantity : 0));
  return Math.max(0, Number(record.quantity) - returned);
}

function normalizePhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.startsWith("63") ? `0${digits.slice(2)}` : digits;
}

function buildCustomerContainerHistory(borrowedRecords, returnRequests, orders = []) {
  let pendingQuantity = returnRequests
    .filter(request => request.status === "Pending")
    .reduce((sum, request) => sum + Number(request.quantity), 0);
  const borrowed = borrowedRecords
    .slice()
    .sort((left, right) =>
      String(left.date_borrowed).localeCompare(String(right.date_borrowed)) || Number(left.id) - Number(right.id)
    )
    .map(record => {
      const remaining = remainingOnBorrowedRecord(record);
      const requested = Math.min(remaining, pendingQuantity);
      pendingQuantity -= requested;
      const returned = remaining === 0 || record.is_returned;
      const order = orders.find(item => String(item.id) === String(record.order_id));
      return {
        ...record,
        order_code: record.order_code || order?.order_code || null,
        remaining_quantity: remaining,
        status: returned ? "Returned" : requested > 0 ? "Return Requested" : "Active / Borrowed"
      };
    })
    .sort((left, right) =>
      String(right.date_borrowed).localeCompare(String(left.date_borrowed)) || Number(right.id) - Number(left.id)
    );
  return {
    borrowed,
    return_requests: returnRequests.slice().sort((left, right) =>
      String(right.created_at).localeCompare(String(left.created_at)) || Number(right.id) - Number(left.id)
    )
  };
}

function customerReturnBalance(data, customerId) {
  const borrowed = data.borrowed_containers
    .filter(record => Number(record.customer_id) === Number(customerId) && !record.is_returned)
    .reduce((sum, record) => sum + remainingOnBorrowedRecord(record), 0);
  const reserved = data.container_return_requests
    .filter(request => Number(request.customer_id) === Number(customerId) && request.status === "Pending")
    .reduce((sum, request) => sum + Number(request.quantity), 0);
  return { borrowed_containers: borrowed, available_to_return: Math.max(0, borrowed - reserved) };
}

export async function customerContainerBalance(req, res) {
  if (usesJsonStore()) {
    const balance = await readJsonStore(data => customerReturnBalance(data, req.user.id));
    return ok(res, balance, "Borrowed container balance loaded.");
  }
  const { rows } = await pool.query(
    `SELECT
       COALESCE(SUM(b.quantity - b.returned_quantity), 0)::INTEGER AS borrowed_containers,
       COALESCE((
         SELECT SUM(r.quantity) FROM container_return_requests r
         WHERE r.customer_id = $1 AND r.status = 'Pending'
       ), 0)::INTEGER AS reserved
     FROM borrowed_containers b
     WHERE b.is_returned = FALSE
       AND (b.customer_id = $1 OR (b.customer_id IS NULL AND $2 <> ''
         AND regexp_replace(regexp_replace(b.customer_phone, '[^0-9]', '', 'g'), '^63', '0') = $2))`,
    [req.user.id, normalizePhone(req.user.phone)]
  );
  const borrowed = Number(rows[0].borrowed_containers);
  const reserved = Number(rows[0].reserved);
  return ok(res, {
    borrowed_containers: borrowed,
    available_to_return: Math.max(0, borrowed - reserved)
  }, "Borrowed container balance loaded.");
}

export async function customerContainerHistory(req, res) {
  if (usesJsonStore()) {
    const history = await readJsonStore(data => {
      const phone = normalizePhone(req.user.phone);
      const borrowed = data.borrowed_containers.filter(record =>
        Number(record.customer_id) === Number(req.user.id) ||
        (record.customer_id == null && phone && normalizePhone(record.customer_phone) === phone)
      );
      const requests = data.container_return_requests.filter(request =>
        Number(request.customer_id) === Number(req.user.id)
      );
      return buildCustomerContainerHistory(borrowed, requests, data.orders);
    });
    return ok(res, history, "Borrowed container history loaded.");
  }

  const phoneDigits = normalizePhone(req.user.phone);
  const [borrowedResult, requestResult] = await Promise.all([
    pool.query(
      `SELECT borrowed.*, order_record.order_code
       FROM borrowed_containers AS borrowed
       LEFT JOIN orders AS order_record ON order_record.id = borrowed.order_id
       WHERE borrowed.customer_id = $1
          OR (borrowed.customer_id IS NULL AND borrowed.customer_phone IS NOT NULL
              AND $2 <> ''
              AND regexp_replace(regexp_replace(borrowed.customer_phone, '[^0-9]', '', 'g'), '^63', '0') = $2)
       ORDER BY borrowed.date_borrowed`,
      [req.user.id, phoneDigits]
    ),
    pool.query(
      `SELECT * FROM container_return_requests
       WHERE customer_id = $1 ORDER BY created_at DESC, id DESC`,
      [req.user.id]
    )
  ]);
  return ok(
    res,
    buildCustomerContainerHistory(borrowedResult.rows, requestResult.rows),
    "Borrowed container history loaded."
  );
}

export async function createContainerReturnRequest(req, res) {
  requireFields(req.body, ["quantity", "method"]);
  const quantity = Number(req.body.quantity);
  const method = String(req.body.method).trim();
  const address = String(req.body.delivery_address || "").trim();
  const note = String(req.body.note || "").trim();
  if (!Number.isInteger(quantity) || quantity < 1) throw new ApiError(422, "Return quantity must be a positive whole number.");
  if (!RETURN_METHODS.includes(method)) throw new ApiError(422, "Choose Rider Pickup or Walk-in Drop-off at Station.");
  if (method === "Rider Pickup" && !address) throw new ApiError(422, "Enter a pickup address.");
  if (address.length > 500 || note.length > 1000) throw new ApiError(422, "Address or note is too long.");

  const request = usesJsonStore()
    ? await updateJsonStore(data => {
      const balance = customerReturnBalance(data, req.user.id);
      if (quantity > balance.available_to_return) throw new ApiError(422, "Return quantity exceeds the borrowed containers available to return.");
      const created = {
        id: data.counters.container_return_request++,
        customer_id: Number(req.user.id),
        customer_name: req.user.full_name,
        customer_phone: req.user.phone || null,
        quantity,
        method,
        delivery_address: method === "Rider Pickup" ? address : null,
        note: note || null,
        status: "Pending",
        created_at: new Date().toISOString(),
        returned_at: null,
        returned_by_user_id: null
      };
      data.container_return_requests.push(created);
      return created;
    })
    : await withTransaction(async client => {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [req.user.id]);
      if (normalizePhone(req.user.phone)) {
        await client.query(
          `UPDATE borrowed_containers
           SET customer_id = $1
           WHERE customer_id IS NULL AND customer_phone IS NOT NULL
             AND regexp_replace(regexp_replace(customer_phone, '[^0-9]', '', 'g'), '^63', '0') = $2`,
          [req.user.id, normalizePhone(req.user.phone)]
        );
      }
      const { rows: balanceRows } = await client.query(
        `SELECT
           COALESCE(SUM(b.quantity - b.returned_quantity), 0)::INTEGER AS borrowed,
           COALESCE((
             SELECT SUM(r.quantity) FROM container_return_requests r
             WHERE r.customer_id = $1 AND r.status = 'Pending'
           ), 0)::INTEGER AS reserved
         FROM borrowed_containers b
         WHERE b.customer_id = $1 AND b.is_returned = FALSE`,
        [req.user.id]
      );
      if (quantity > Number(balanceRows[0].borrowed) - Number(balanceRows[0].reserved)) {
        throw new ApiError(422, "Return quantity exceeds the borrowed containers available to return.");
      }
      const { rows } = await client.query(
        `INSERT INTO container_return_requests
         (customer_id, quantity, method, delivery_address, note)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [req.user.id, quantity, method, method === "Rider Pickup" ? address : null, note || null]
      );
      return { ...rows[0], customer_name: req.user.full_name, customer_phone: req.user.phone || null };
    });

  const message = `From ${req.user.full_name} — ${quantity} gallon${quantity === 1 ? "" : "s"}, ${method}.`;
  await notifyRoles(["rider", "washer", "admin"], {
    title: "Container Return Request",
    message,
    type: "container_return_request"
  });
  return ok(res, request, "Container return request submitted.", 201);
}

export async function staffContainerReturnRequests(_req, res) {
  const requests = usesJsonStore()
    ? await readJsonStore(data => data.container_return_requests
      .filter(request => request.status === "Pending")
      .sort((left, right) => String(right.created_at).localeCompare(String(left.created_at)))
      .map(request => {
        const customer = data.users.find(user => user.id === Number(request.customer_id));
        return {
          ...request,
          customer_name: request.customer_name || customer?.full_name || "Customer",
          customer_phone: request.customer_phone || customer?.phone || null
        };
      }))
    : (await pool.query(
      `SELECT request.*, customer.full_name AS customer_name, customer.phone AS customer_phone
       FROM container_return_requests request
       JOIN users customer ON customer.id = request.customer_id
       WHERE request.status = 'Pending'
       ORDER BY request.created_at DESC`
    )).rows;
  return ok(res, requests, "Active container return requests loaded.");
}

export async function markContainerReturnReceived(req, res) {
  const result = usesJsonStore()
    ? await updateJsonStore(data => {
      const request = data.container_return_requests.find(item =>
        item.id === Number(req.params.id) && item.status === "Pending"
      );
      if (!request) throw new ApiError(404, "Active container return request not found.");

      const lots = data.borrowed_containers
        .filter(record => Number(record.customer_id) === Number(request.customer_id) && !record.is_returned)
        .sort((left, right) => String(left.date_borrowed).localeCompare(String(right.date_borrowed)) || Number(left.id) - Number(right.id));
      const available = lots.reduce((sum, lot) => sum + remainingOnBorrowedRecord(lot), 0);
      if (available < Number(request.quantity)) throw new ApiError(409, "The customer's borrowed-container balance changed; refresh and review the request.");

      let remaining = Number(request.quantity);
      const stockIncrements = {};
      for (const lot of lots) {
        if (!remaining) break;
        const returned = Math.min(remaining, remainingOnBorrowedRecord(lot));
        if (!returned) continue;
        lot.returned_quantity = Number(lot.returned_quantity || 0) + returned;
        lot.is_returned = lot.returned_quantity >= Number(lot.quantity);
        if (lot.is_returned) lot.date_returned = new Date().toISOString();
        const code = containerCode(lot.container_size);
        if (!code) throw new ApiError(409, `No inventory category exists for ${lot.container_size} containers.`);
        stockIncrements[code] = (stockIncrements[code] || 0) + returned;
        remaining -= returned;
      }
      for (const [code, amount] of Object.entries(stockIncrements)) {
        const item = data.inventory.find(entry => entry.item_code === code);
        if (!item) throw new ApiError(409, `Inventory stock for ${code} containers is not configured.`);
        item.quantity = Number(item.quantity) + amount;
      }
      request.status = "Completed";
      request.returned_at = new Date().toISOString();
      request.returned_by_user_id = Number(req.user.id);
      return request;
    })
    : await withTransaction(async client => {
      const { rows: requestRows } = await client.query(
        "SELECT * FROM container_return_requests WHERE id = $1 FOR UPDATE",
        [req.params.id]
      );
      const request = requestRows[0];
      if (!request || request.status !== "Pending") throw new ApiError(404, "Active container return request not found.");

      const { rows: lots } = await client.query(
        `SELECT * FROM borrowed_containers
         WHERE customer_id = $1 AND is_returned = FALSE AND returned_quantity < quantity
         ORDER BY date_borrowed, id FOR UPDATE`,
        [request.customer_id]
      );
      const available = lots.reduce((sum, lot) => sum + remainingOnBorrowedRecord(lot), 0);
      if (available < Number(request.quantity)) throw new ApiError(409, "The customer's borrowed-container balance changed; refresh and review the request.");

      let remaining = Number(request.quantity);
      const stockIncrements = {};
      for (const lot of lots) {
        if (!remaining) break;
        const returned = Math.min(remaining, remainingOnBorrowedRecord(lot));
        if (!returned) continue;
        const returnedQuantity = Number(lot.returned_quantity || 0) + returned;
        const isReturned = returnedQuantity >= Number(lot.quantity);
        await client.query(
          `UPDATE borrowed_containers
           SET returned_quantity = $1, is_returned = $2, date_returned = CASE WHEN $2 THEN NOW() ELSE date_returned END
           WHERE id = $3`,
          [returnedQuantity, isReturned, lot.id]
        );
        const code = containerCode(lot.container_size);
        if (!code) throw new ApiError(409, `No inventory category exists for ${lot.container_size} containers.`);
        stockIncrements[code] = (stockIncrements[code] || 0) + returned;
        remaining -= returned;
      }
      for (const [code, amount] of Object.entries(stockIncrements)) {
        const { rowCount } = await client.query(
          "UPDATE inventory SET quantity = quantity + $1, updated_at = NOW() WHERE item_code = $2",
          [amount, code]
        );
        if (!rowCount) throw new ApiError(409, `Inventory stock for ${code} containers is not configured.`);
      }
      const { rows } = await client.query(
        `UPDATE container_return_requests
         SET status = 'Completed', returned_at = NOW(), returned_by_user_id = $1
         WHERE id = $2 AND status = 'Pending' RETURNING *`,
        [req.user.id, request.id]
      );
      return rows[0];
    });

  await notifyUsers([result.customer_id], {
    title: "Container Return Confirmed",
    message: `${Number(result.quantity)} borrowed gallon${Number(result.quantity) === 1 ? "" : "s"} have been marked as returned.`,
    type: "container_return_completed"
  });
  return ok(res, result, "Container return recorded.");
}
