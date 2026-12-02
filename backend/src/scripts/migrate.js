import { pool } from "../db.js";
import { runMigrations } from "../services/migrations.js";

try {
  await runMigrations(pool);
} finally {
  await pool.end();
}