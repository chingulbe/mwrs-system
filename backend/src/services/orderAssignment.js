export async function leastLoadedActiveRider(client) {
  const { rows } = await client.query(
    `SELECT u.id FROM users u
     LEFT JOIN (
       SELECT rider_id, COUNT(*) AS active_orders FROM orders
       WHERE rider_id IS NOT NULL AND status <> 'Delivered' GROUP BY rider_id
     ) load ON load.rider_id = u.id
     WHERE u.role = 'rider' AND u.is_active = TRUE
     ORDER BY COALESCE(load.active_orders, 0), u.id LIMIT 1`
  );
  return rows[0]?.id || null;
}