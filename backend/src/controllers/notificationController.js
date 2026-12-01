import { pool, usesJsonStore } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { ApiError, ok } from "../utils/api.js";

export async function listNotifications(req, res) {
  const list = usesJsonStore()
    ? await readJsonStore(data => data.notifications
      .filter(item => item.recipient_user_id === Number(req.user.id))
      .sort((left, right) =>
        String(right.created_at || right.createdAt || right.id || "").localeCompare(
          String(left.created_at || left.createdAt || left.id || "")
        )
      ).slice(0, 50))
    : (await pool.query(
      `SELECT * FROM notifications WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.user.id]
    )).rows;
  return ok(res, { list, unread_count: list.filter(item => !(item.is_read ?? item.read)).length }, "Notifications loaded.");
}

export async function markRead(req, res) {
  if (usesJsonStore()) {
    const notification = await updateJsonStore(data => {
      const item = data.notifications.find(value => value.id === Number(req.params.id) && value.recipient_user_id === Number(req.user.id));
      if (!item) return null;
      item.is_read = true;
      item.read_at = new Date().toISOString();
      return item;
    });
    if (!notification) throw new ApiError(404, "Notification not found.");
    return ok(res, notification, "Notification marked as read.");
  }
  const { rows } = await pool.query(
    `UPDATE notifications SET is_read = TRUE WHERE id = $1 AND recipient_user_id = $2 RETURNING *`, [req.params.id, req.user.id]
  );
  if (!rows[0]) throw new ApiError(404, "Notification not found.");
  return ok(res, rows[0], "Notification marked as read.");
}

export async function markAllRead(req, res) {
  if (usesJsonStore()) {
    const count = await updateJsonStore(data => {
      let updated = 0;
      for (const item of data.notifications) {
        if (item.recipient_user_id === Number(req.user.id) && !item.is_read) {
          item.is_read = true;
          item.read_at = new Date().toISOString();
          updated++;
        }
      }
      return updated;
    });
    return ok(res, { updated: count }, "Notifications marked as read.");
  }
  const { rowCount } = await pool.query("UPDATE notifications SET is_read = TRUE WHERE recipient_user_id = $1 AND is_read = FALSE", [req.user.id]);
  return ok(res, { updated: rowCount }, "Notifications marked as read.");
}