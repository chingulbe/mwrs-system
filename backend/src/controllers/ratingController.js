import { pool, usesJsonStore, withTransaction } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { notifyRole } from "../services/notifications.js";
import { ApiError, ok } from "../utils/api.js";

export async function submitRating(req, res) {
  const rating = Number(req.body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ApiError(422, "Rating must be an integer from 1 to 5.");
  const comment = String(req.body.comment || "").trim();
  if (comment.length > 1000) throw new ApiError(422, "Review comments must be 1,000 characters or fewer.");

  const result = usesJsonStore()
    ? await updateJsonStore(data => {
      const order = data.orders.find(item => item.id === Number(req.params.id) && item.customer_id === Number(req.user.id));
      if (!order || order.status !== "Delivered") return null;
      const existing = data.ratings.find(item => item.order_id === order.id);
      const review = existing || {
        id: data.counters.rating++, order_id: order.id, customer_id: Number(req.user.id),
        created_at: new Date().toISOString()
      };
      review.rating = rating;
      review.comment = comment || null;
      review.updated_at = new Date().toISOString();
      order.rating = rating;
      if (!existing) data.ratings.push(review);
      return { review, order_code: order.order_code, customer_name: order.customer_name };
    })
    : await withTransaction(async client => {
      const { rows: orders } = await client.query(
        "SELECT id, order_code, customer_name FROM orders WHERE id = $1 AND customer_id = $2 AND status = 'Delivered' FOR UPDATE",
        [req.params.id, req.user.id]
      );
      if (!orders[0]) return null;
      const { rows } = await client.query(
        `INSERT INTO ratings (order_id, customer_id, rating, comment)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (order_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment, updated_at = NOW()
         RETURNING *`, [orders[0].id, req.user.id, rating, comment || null]
      );
      await client.query("UPDATE orders SET rating = $1 WHERE id = $2", [rating, orders[0].id]);
      return { review: rows[0], order_code: orders[0].order_code, customer_name: orders[0].customer_name };
    });
  if (!result) throw new ApiError(404, "Only your delivered orders can be rated.");
  await notifyRole("admin", {
    title: "New customer review",
    message: `${result.customer_name} rated order ${result.order_code}: ${rating}/5${comment ? ` · ${comment}` : ""}`,
    type: "rating",
    orderId: result.review.order_id
  });
  return ok(res, result.review, "Review submitted.", 201);
}

export async function adminRatings(_req, res) {
  if (usesJsonStore()) {
    const ratings = await readJsonStore(data => data.ratings.slice()
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      )
      .map(review => {
        const order = data.orders.find(item => item.id === review.order_id);
        const customer = data.users.find(user => user.id === review.customer_id);
        return { ...review, customer_name: customer?.full_name || order?.customer_name || "Customer", order_code: order?.order_code || null };
      }));
    return ok(res, ratings, "Ratings loaded.");
  }
  const { rows } = await pool.query(
    `SELECT r.*, u.full_name AS customer_name, o.order_code
     FROM ratings r JOIN users u ON u.id = r.customer_id JOIN orders o ON o.id = r.order_id
     ORDER BY r.created_at DESC`
  );
  return ok(res, rows, "Ratings loaded.");
}

export async function publicRatingSummary(_req, res) {
  if (usesJsonStore()) {
    const summary = await readJsonStore(data => {
      const count = data.ratings.length;
      const total = data.ratings.reduce((sum, review) => sum + Number(review.rating), 0);
      return { average: count ? Math.round(total / count * 10) / 10 : 0, count };
    });
    return ok(res, summary, "Rating summary loaded.");
  }
  const { rows } = await pool.query("SELECT COALESCE(ROUND(AVG(rating)::numeric, 1), 0) AS average, COUNT(*)::int AS count FROM ratings");
  return ok(res, { average: Number(rows[0].average), count: Number(rows[0].count) }, "Rating summary loaded.");
}