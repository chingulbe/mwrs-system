import pg from "pg";
import { config } from "./config.js";
import { initializeJsonStore } from "./jsonStore.js";
import { runMigrations } from "./services/migrations.js";

const { Pool } = pg;
export const pool = new Pool({ connectionString: config.databaseUrl });
let storageMode = config.databaseUrl ? "postgres" : "json";

export const usesJsonStore = () => storageMode === "json";
export const getStorageMode = () => storageMode;

export async function activateJsonFallback(reason) {
  if (storageMode !== "json") {
    storageMode = "json";
    console.warn(`PostgreSQL unavailable (${reason?.code || reason?.message || "connection failed"}); using the local JSON store.`);
  }
  await initializeJsonStore();
}

export async function initializeStorage() {
  if (!config.databaseUrl) {
    await activateJsonFallback(new Error("DATABASE_URL is not configured"));
    return;
  }
  try {
    await pool.query("SELECT 1");
  } catch (error) {
    await activateJsonFallback(error);
    return;
  }
  await runMigrations(pool);
  storageMode = "postgres";
  console.info("Using PostgreSQL storage.");
}

export async function withTransaction(callback) {
  if (usesJsonStore()) throw new Error("Transactions are unavailable while using the JSON store.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { /* Keep the original database failure. */ }
    if (["ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "57P03"].includes(error.code)) await activateJsonFallback(error);
    throw error;
  } finally {
    client.release();
  }
}