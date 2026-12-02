import { readdir, readFile } from "node:fs/promises";

const migrationDirectory = new URL("../../database/migrations/", import.meta.url);
const migrationLockId = 374291651;

export async function runMigrations(pool) {
  const migrationFiles = (await readdir(migrationDirectory))
    .filter(file => /^\d+_.+\.sql$/.test(file))
    .sort();
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query("SELECT pg_advisory_lock($1::integer)", [migrationLockId]);
    lockAcquired = true;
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
  } finally {
    try {
      if (lockAcquired) {
        await client.query("SELECT pg_advisory_unlock($1::integer)", [migrationLockId]);
      }
    } finally {
      client.release();
    }
  }
}
