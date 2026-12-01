import { readdir, readFile } from "node:fs/promises";
import { pool } from "../db.js";

const migrationDirectory = new URL("../../database/migrations/", import.meta.url);
const migrationFiles = (await readdir(migrationDirectory)).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
const client = await pool.connect();
try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  for (const migrationName of migrationFiles) {
    const applied = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [migrationName]);
    if (applied.rowCount) continue;
    await client.query("BEGIN");
    try {
      await client.query(await readFile(new URL(migrationName, migrationDirectory), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [migrationName]);
      await client.query("COMMIT");
      console.info(`Applied ${migrationName}.`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  console.info("Database migrations are current.");
} catch (error) {
  throw error;
} finally {
  client.release();
  await pool.end();
}