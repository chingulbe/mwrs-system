import { pool, usesJsonStore } from "../db.js";
import { readJsonStore, updateJsonStore } from "../jsonStore.js";
import { ApiError, ok } from "../utils/api.js";

export async function getStationOpen() {
  if (usesJsonStore()) {
    return readJsonStore(data => data.station_open !== false);
  }
  const { rows } = await pool.query("SELECT is_open FROM station_settings WHERE id = 1");
  if (!rows[0]) throw new Error("Station status has not been initialized.");
  return rows[0].is_open === true;
}

export async function stationStatus(_req, res) {
  return ok(res, { stationOpen: await getStationOpen() }, "Station status loaded.");
}

export async function updateStationStatus(req, res) {
  if (typeof req.body?.stationOpen !== "boolean") {
    throw new ApiError(422, "stationOpen must be true or false.");
  }

  let stationOpen;
  if (usesJsonStore()) {
    stationOpen = await updateJsonStore(data => {
      data.station_open = req.body.stationOpen;
      return data.station_open;
    });
  } else {
    const { rows } = await pool.query(
      `INSERT INTO station_settings (id, is_open, updated_by_user_id)
       VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE
       SET is_open = EXCLUDED.is_open,
           updated_by_user_id = EXCLUDED.updated_by_user_id,
           updated_at = NOW()
       RETURNING is_open`,
      [req.body.stationOpen, req.user.id]
    );
    stationOpen = rows[0].is_open;
  }

  return ok(res, { stationOpen }, `Station is now ${stationOpen ? "open" : "closed"}.`);
}
