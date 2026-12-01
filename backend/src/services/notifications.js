import { pool, usesJsonStore } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";

export async function notifyUsers(userIds, { title, message, type = "general", orderId = null }) {
  const recipients = [...new Set(userIds.map(Number).filter(Number.isFinite))];
  if (!recipients.length) return;
  if (usesJsonStore()) {
    await updateJsonStore(data => {
      const now = new Date().toISOString();
      for (const userId of recipients) {
        data.notifications.push({
          id: data.counters.notification++, recipient_user_id: userId,
          title, message, notification_type: type, related_order_id: orderId,
          is_read: false, created_at: now
        });
      }
    });
    return;
  }
  await pool.query(
    `INSERT INTO notifications (recipient_user_id, title, message, notification_type, related_order_id)
     SELECT recipient_id, $2, $3, $4, $5 FROM unnest($1::bigint[]) AS recipient_id`,
    [recipients, title, message, type, orderId]
  );
}

export async function notifyRole(role, notification) {
  return notifyRoles([role], notification);
}

export async function notifyRoles(roles, notification) {
  const allowedRoles = [...new Set(roles.map(role => String(role).toLowerCase()))];
  if (!allowedRoles.length) return;
  if (usesJsonStore()) {
    const ids = await readJsonStore(data => data.users
      .filter(user => allowedRoles.includes(String(user.role || "").toLowerCase()) && user.is_active !== false)
      .map(user => user.id));
    return notifyUsers(ids, notification);
  }
  const { rows } = await pool.query("SELECT id FROM users WHERE role = ANY($1::text[]) AND is_active = TRUE", [allowedRoles]);
  return notifyUsers(rows.map(user => user.id), notification);
}